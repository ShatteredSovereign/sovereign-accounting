/**
 * Deterministic, idempotent GL Batch Importer (sovereign.gl-batch.v1).
 *
 * Resolves or provisions chart-of-accounts entries, attaches the canonical batch
 * as a SHA-256 source document, and enforces atomic idempotency (FM-006, FM-024)
 * so re-importing the same batch is always a safe no-op.
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Books } from '../core/books.ts';
import { canonicalize } from '../core/canonical.ts';
import { fail } from '../core/errors.ts';
import type { AccountClass, NormalSide } from '../core/events.ts';
import { sha256, toHex } from '../core/hash.ts';
import { readJsonFileOrNull, writeJsonAtomic } from './fs-atomic.ts';
import {
  GL_BATCH_CONTRACT,
  GL_JOURNAL_CONTRACT,
  parseGlBatchPayload,
  serializeBatchForSeal,
  type NormalizedGlBatch,
  type NormalizedGlEntry,
  type NormalizedGlLine,
} from './gl-batch-parser.ts';

export {
  GL_BATCH_CONTRACT,
  GL_JOURNAL_CONTRACT,
  parseGlBatchPayload,
  type NormalizedGlBatch,
  type NormalizedGlEntry,
  type NormalizedGlLine,
};

const IDEMPOTENCY_FILE = 'gl-batch-imports.json';

/** Account resolution diagnostic emitted per distinct account in a batch. */
export interface GlBatchAccountDiagnostic {
  readonly accountCode: string;
  readonly accountName: string;
  readonly action: 'matched' | 'created' | 'mapped';
  readonly mappedTo: string;
  readonly accountClass: AccountClass;
}

/** Options controlling GL batch import behavior. */
export interface GlBatchImportOptions {
  readonly actor: string;
  readonly accountMap?: ReadonlyMap<string, string> | Readonly<Record<string, string>>;
  readonly autoCreateAccounts?: boolean;
  readonly idempotencyDir?: string;
}

/** Outcome returned by importGlBatch. */
export interface GlBatchImportResult {
  readonly contract: typeof GL_BATCH_CONTRACT;
  readonly sourceModule: string;
  readonly batchId: string;
  readonly sealSha256: string;
  readonly skipped: boolean;
  readonly postedEntryNumbers: readonly number[];
  readonly skippedEntryKeys: readonly string[];
  readonly totalDebitsCents: bigint;
  readonly totalCreditsCents: bigint;
  readonly accountDiagnostics: readonly GlBatchAccountDiagnostic[];
}

interface PersistedEntryRecord {
  readonly entryNumber: number;
  readonly proposalId: number;
  readonly batchId: string;
  readonly importedAt: string;
}

interface IdempotencyLedger {
  readonly version: 1;
  readonly seals: Record<string, { readonly batchId: string; readonly entryNumbers: readonly number[]; readonly importedAt: string }>;
  readonly entries: Record<string, PersistedEntryRecord>;
}

function inferAccountSpec(code: string, name: string): { readonly cls: AccountClass; readonly normal: NormalSide } {
  const first = code.charAt(0);
  if (first === '1') {
    const isContra = code.endsWith('9') || /accum|contra|allowance/i.test(name);
    return { cls: 'A', normal: isContra ? 'C' : 'D' };
  }
  if (first === '2') return { cls: 'L', normal: 'C' };
  if (first === '3') return { cls: 'E', normal: 'C' };
  if (first === '4') return { cls: 'R', normal: 'C' };
  return { cls: 'X', normal: 'D' };
}

function lookupMappedAccount(
  code: string,
  accountMap: GlBatchImportOptions['accountMap'],
): string | undefined {
  if (accountMap === undefined) return undefined;
  if (accountMap instanceof Map) return (accountMap as ReadonlyMap<string, string>).get(code);
  const rec = accountMap as Record<string, string>;
  return Object.hasOwn(rec, code) ? rec[code] : undefined;
}

function resolveSingleAccount(
  books: Books,
  existing: Map<string, ReturnType<Books['accounts']>[number]>,
  line: NormalizedGlLine,
  options: GlBatchImportOptions,
): { readonly mappedTo: string; readonly diagnostic: GlBatchAccountDiagnostic } {
  const mapped = lookupMappedAccount(line.accountCode, options.accountMap);
  const targetCode = mapped ?? line.accountCode;
  const found = existing.get(targetCode);
  if (found !== undefined) {
    return {
      mappedTo: targetCode,
      diagnostic: {
        accountCode: line.accountCode,
        accountName: line.accountName,
        action: mapped !== undefined ? 'mapped' : 'matched',
        mappedTo: targetCode,
        accountClass: found.class,
      },
    };
  }
  if (options.autoCreateAccounts === false) {
    fail('NOT_FOUND', `Account ${targetCode} (from ${line.accountCode} "${line.accountName}") does not exist in Books`);
  }
  const spec = inferAccountSpec(targetCode, line.accountName);
  const created = books.addAccount(
    { number: targetCode, name: line.accountName, class: spec.cls, normal: spec.normal },
    options.actor,
  );
  existing.set(created.number, created);
  return {
    mappedTo: created.number,
    diagnostic: {
      accountCode: line.accountCode,
      accountName: line.accountName,
      action: 'created',
      mappedTo: created.number,
      accountClass: created.class,
    },
  };
}

function resolveBatchAccounts(
  books: Books,
  batch: NormalizedGlBatch,
  options: GlBatchImportOptions,
): { readonly resolvedCodes: ReadonlyMap<string, string>; readonly diagnostics: readonly GlBatchAccountDiagnostic[] } {
  const existing = new Map(books.accounts().map((a) => [a.number, a]));
  const resolvedCodes = new Map<string, string>();
  const diagnostics: GlBatchAccountDiagnostic[] = [];
  for (const entry of batch.entries) {
    for (const line of entry.lines) {
      if (resolvedCodes.has(line.accountCode)) continue;
      const res = resolveSingleAccount(books, existing, line, options);
      resolvedCodes.set(line.accountCode, res.mappedTo);
      diagnostics.push(res.diagnostic);
    }
  }
  return { resolvedCodes, diagnostics };
}

function loadIdempotencyLedger(ledgerPath: string): IdempotencyLedger {
  const raw = readJsonFileOrNull(ledgerPath) as Partial<IdempotencyLedger> | null;
  if (raw !== null && raw.version === 1 && raw.seals !== undefined && raw.entries !== undefined) {
    return { version: 1, seals: { ...raw.seals }, entries: { ...raw.entries } };
  }
  return { version: 1, seals: {}, entries: {} };
}

function attachCanonicalSource(books: Books, batch: NormalizedGlBatch, actor: string): string {
  const canonicalText = canonicalize(serializeBatchForSeal(batch.sourceModule, batch.entries));
  const digest = toHex(sha256(canonicalText));
  const existing = books.sourceBySha256(digest);
  if (existing !== null) return existing.displayNo;
  const dir = mkdtempSync(join(tmpdir(), 'sa-gl-batch-'));
  try {
    const filePath = join(dir, `${batch.batchId.replace(/[^a-zA-Z0-9_-]/g, '-')}.json`);
    writeFileSync(filePath, canonicalText, 'utf8');
    return books.addSource({ path: filePath, provenance: 'firm', mediaType: 'application/json' }, actor).displayNo;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

interface PostEntryContext {
  readonly resolvedCodes: ReadonlyMap<string, string>;
  readonly sourceNo: string;
  readonly actor: string;
}

function postSingleEntry(
  books: Books,
  entry: NormalizedGlEntry,
  ctx: PostEntryContext,
): { readonly entryNumber: number; readonly proposalId: number } {
  const proposal = books.propose(
    {
      date: entry.date,
      memo: entry.memo,
      lines: entry.lines.map((l) => {
        const account = ctx.resolvedCodes.get(l.accountCode) ?? l.accountCode;
        const amountCents = l.debitCents > 0n ? l.debitCents : -l.creditCents;
        return l.memo !== undefined ? { account, amountCents, memo: l.memo } : { account, amountCents };
      }),
      cites: [{ source: ctx.sourceNo, quote: entry.idempotencyKey }],
    },
    ctx.actor,
  );
  const subj = books.subject(`proposal:${String(proposal.id)}`);
  books.sign(
    {
      subject: subj.ref,
      role: 'approver',
      statement: `Approved GL batch entry ${entry.idempotencyKey}`,
      contentHash: subj.contentHash,
    },
    ctx.actor,
  );
  const posted = books.post(proposal.id, ctx.actor);
  return { entryNumber: posted.number, proposalId: proposal.id };
}

function skippedResult(batch: NormalizedGlBatch, skippedEntryKeys: readonly string[]): GlBatchImportResult {
  return {
    contract: GL_BATCH_CONTRACT,
    sourceModule: batch.sourceModule,
    batchId: batch.batchId,
    sealSha256: batch.sealSha256,
    skipped: true,
    postedEntryNumbers: [],
    skippedEntryKeys,
    totalDebitsCents: batch.totalDebitsCents,
    totalCreditsCents: batch.totalCreditsCents,
    accountDiagnostics: [],
  };
}

/**
 * Deterministically and idempotently imports a `sovereign.gl-batch.v1` (or
 * `sovereign.gl-journal.v1`) payload into SQLite Books. Re-importing an already
 * recorded batch seal or entry idempotency key is a safe no-op (`skipped: true`).
 */
export function importGlBatch(
  books: Books,
  payload: unknown,
  options: GlBatchImportOptions,
): GlBatchImportResult {
  const batch = parseGlBatchPayload(payload);
  const ledgerPath = join(options.idempotencyDir ?? books.dir, IDEMPOTENCY_FILE);
  const ledger = loadIdempotencyLedger(ledgerPath);

  if (Object.hasOwn(ledger.seals, batch.sealSha256)) {
    return skippedResult(batch, batch.entries.map((e) => e.idempotencyKey));
  }

  const pending = batch.entries.filter((e) => !Object.hasOwn(ledger.entries, e.idempotencyKey));
  const skippedEntryKeys = batch.entries
    .filter((e) => Object.hasOwn(ledger.entries, e.idempotencyKey))
    .map((e) => e.idempotencyKey);
  if (pending.length === 0) return skippedResult(batch, skippedEntryKeys);

  const { resolvedCodes, diagnostics } = resolveBatchAccounts(books, batch, options);
  const sourceNo = attachCanonicalSource(books, batch, options.actor);
  const now = new Date().toISOString();
  const postedEntryNumbers: number[] = [];

  for (const entry of pending) {
    const posted = postSingleEntry(books, entry, { resolvedCodes, sourceNo, actor: options.actor });
    postedEntryNumbers.push(posted.entryNumber);
    ledger.entries[entry.idempotencyKey] = {
      entryNumber: posted.entryNumber,
      proposalId: posted.proposalId,
      batchId: batch.batchId,
      importedAt: now,
    };
  }

  ledger.seals[batch.sealSha256] = { batchId: batch.batchId, entryNumbers: postedEntryNumbers, importedAt: now };
  writeJsonAtomic(ledgerPath, ledger);

  return {
    contract: GL_BATCH_CONTRACT,
    sourceModule: batch.sourceModule,
    batchId: batch.batchId,
    sealSha256: batch.sealSha256,
    skipped: false,
    postedEntryNumbers,
    skippedEntryKeys,
    totalDebitsCents: batch.totalDebitsCents,
    totalCreditsCents: batch.totalCreditsCents,
    accountDiagnostics: diagnostics,
  };
}
