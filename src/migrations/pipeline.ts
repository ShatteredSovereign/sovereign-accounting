/**
 * Safe Zero-Re-Key Migration Pipeline: dry-run preview + idempotent commit
 * with deterministic external-ID SHA-256 hashing (FM-024) and post-import trial-balance proof.
 */
import { createHash } from 'node:crypto';
import { closeSync, constants as fsConstants, existsSync, fstatSync, lstatSync, mkdirSync, mkdtempSync, openSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { Books } from '../core/books.ts';
import { decodeText } from '../core/csv.ts';
import { fail } from '../core/errors.ts';
import type { AccountClass } from '../core/events.ts';
import { parseQboCsv, parseTrialBalanceCsv, parseWaveCsv, parseXeroCsv } from './csv-parsers.ts';
import { parseQbdIif } from './iif.ts';
import type {
  MigrationAccount,
  MigrationCommitReport,
  MigrationPreviewReport,
  MigrationSource,
  MigrationTransaction,
  ParsedMigration,
  PreviewMappedAccount,
  PreviewUnmappedAccount,
} from './types.ts';

const BASE_CODE_ASSET = 1500;
const BASE_CODE_LIABILITY = 2500;
const BASE_CODE_EQUITY = 3500;
const BASE_CODE_REVENUE = 4500;
const BASE_CODE_EXPENSE = 6500;
const BASE_CODE_FALLBACK = 9000;

const CLASS_CODE_BASE: ReadonlyMap<AccountClass, number> = new Map<AccountClass, number>([
  ['A', BASE_CODE_ASSET],
  ['L', BASE_CODE_LIABILITY],
  ['E', BASE_CODE_EQUITY],
  ['R', BASE_CODE_REVENUE],
  ['X', BASE_CODE_EXPENSE],
]);

const MIGRATION_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS migration_imports (
  external_hash TEXT PRIMARY KEY,
  source TEXT NOT NULL,
  external_ref TEXT NOT NULL,
  ledger_entry_number INTEGER NOT NULL,
  imported_at TEXT NOT NULL
) STRICT;
`;

/** Options for committing a migration into Books. */
export interface CommitMigrationOptions {
  readonly booksPath: string;
  readonly actor: string;
  readonly openingDate?: string;
}

function migrationStorePath(booksPath: string): string {
  const resolved = resolve(booksPath);
  return resolved.endsWith('.sqlite')
    ? `${resolved.slice(0, -'.sqlite'.length)}.migrations.sqlite`
    : `${resolved}.migrations.sqlite`;
}

function assertNotSymlink(filePath: string): void {
  if (!existsSync(filePath)) return;
  if (lstatSync(filePath).isSymbolicLink()) fail('INVALID_INPUT', `Refusing symlinked migration store: ${filePath}`);
  const noFollow = typeof fsConstants.O_NOFOLLOW === 'number' ? fsConstants.O_NOFOLLOW : 0;
  const fd = openSync(filePath, fsConstants.O_RDONLY | noFollow);
  try {
    if (!fstatSync(fd).isFile()) fail('INVALID_INPUT', `Migration store is not a regular file: ${filePath}`);
  } finally {
    closeSync(fd);
  }
}

/** Parses raw string or bytes for any supported migration source. */
export function parseMigrationInput(
  source: MigrationSource,
  rawInput: string | Uint8Array,
  openingDate = '2026-01-01',
): ParsedMigration {
  const text = typeof rawInput === 'string' ? rawInput : decodeText(rawInput).text;
  const runners = new Map<string, (t: string, d: string) => ParsedMigration>([
    ['qbo-iif', (t) => parseQbdIif(t)],
    ['qbo-csv', parseQboCsv],
    ['xero-csv', parseXeroCsv],
    ['wave-csv', parseWaveCsv],
    ['trial-balance', parseTrialBalanceCsv],
  ]);
  const runner = runners.get(source);
  if (runner === undefined) fail('INVALID_INPUT', `Unsupported migration source: ${source}`);
  return runner(text, openingDate);
}

function collectAllAccounts(parsed: ParsedMigration): MigrationAccount[] {
  const byName = new Map<string, MigrationAccount>();
  for (const a of parsed.accounts) byName.set(a.name.toLowerCase(), a);
  for (const tx of parsed.transactions) {
    for (const sp of tx.splits) {
      const k = sp.accountName.toLowerCase();
      if (!byName.has(k)) {
        byName.set(k, { code: sp.accountCode, name: sp.accountName, sourceType: '', suggestedClass: 'X' });
      }
    }
  }
  return [...byName.values()];
}

function allocateCode(cls: AccountClass, preferred: string, used: Set<string>): string {
  if (preferred !== '' && !used.has(preferred)) {
    used.add(preferred);
    return preferred;
  }
  let n = CLASS_CODE_BASE.get(cls) ?? BASE_CODE_FALLBACK;
  while (used.has(String(n))) n++;
  const code = String(n);
  used.add(code);
  return code;
}

/** Computes a deterministic SHA-256 external ID hash for idempotent re-import skipping. */
export function computeTransactionExternalHash(source: MigrationSource, tx: MigrationTransaction): string {
  const canonicalSplits = [...tx.splits]
    .map((s) => `${s.accountName.toLowerCase()}|${s.amountCents.toString()}`)
    .sort()
    .join(';');
  const payload = `${source}|${tx.externalRef}|${tx.date}|${tx.memo}|${canonicalSplits}`;
  return createHash('sha256').update(payload, 'utf8').digest('hex');
}

function resolveAccountMappings(
  books: Books,
  allAccounts: readonly MigrationAccount[],
): { mapped: PreviewMappedAccount[]; unmapped: PreviewUnmappedAccount[]; nameToNumber: Map<string, string> } {
  const existing = books.accounts();
  const usedNumbers = new Set(existing.map((a) => a.number));
  const byNumber = new Map(existing.map((a) => [a.number.toLowerCase(), a]));
  const byName = new Map(existing.map((a) => [a.name.toLowerCase(), a]));
  const mapped: PreviewMappedAccount[] = [];
  const unmapped: PreviewUnmappedAccount[] = [];
  const nameToNumber = new Map<string, string>();

  for (const a of allAccounts) {
    const match = (a.code !== '' ? byNumber.get(a.code.toLowerCase()) : undefined) ?? byName.get(a.name.toLowerCase());
    if (match !== undefined) {
      mapped.push({ sourceName: a.name, targetNumber: match.number, targetName: match.name, accountClass: match.class });
      nameToNumber.set(a.name.toLowerCase(), match.number);
    } else {
      const suggestedCode = allocateCode(a.suggestedClass, a.code, usedNumbers);
      unmapped.push({ sourceName: a.name, suggestedCode, suggestedClass: a.suggestedClass, sourceType: a.sourceType });
      nameToNumber.set(a.name.toLowerCase(), suggestedCode);
    }
  }
  return { mapped, unmapped, nameToNumber };
}

/** Dry-run migration preview: returns account mappings, transaction count, and pre-import balance proof. */
export function previewMigration(
  books: Books,
  source: MigrationSource,
  rawInput: string | Uint8Array,
  openingDate = '2026-01-01',
): MigrationPreviewReport {
  const parsed = parseMigrationInput(source, rawInput, openingDate);
  const { mapped, unmapped } = resolveAccountMappings(books, collectAllAccounts(parsed));
  let totalDebitsCents = 0n;
  let totalCreditsCents = 0n;
  for (const tx of parsed.transactions) {
    for (const s of tx.splits) {
      if (s.amountCents > 0n) totalDebitsCents += s.amountCents;
      else if (s.amountCents < 0n) totalCreditsCents += -s.amountCents;
    }
  }
  return {
    source,
    mappedAccounts: mapped,
    unmappedAccounts: unmapped,
    transactionCount: parsed.transactions.length,
    totalDebitsCents,
    totalCreditsCents,
    balanced: totalDebitsCents === totalCreditsCents,
    warnings: parsed.warnings,
    sanitizedFieldCount: parsed.sanitizedFieldCount,
  };
}

function attachMigrationSource(books: Books, source: MigrationSource, txCount: number, actor: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'sa-mig-src-'));
  try {
    const filePath = join(dir, `migration-${source}.json`);
    writeFileSync(filePath, JSON.stringify({ source, txCount, importedAt: new Date().toISOString() }, null, 2), 'utf8');
    return books.addSource({ path: filePath, provenance: 'client' }, actor).displayNo;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

interface PostBatchCtx {
  readonly books: Books;
  readonly db: DatabaseSync;
  readonly source: MigrationSource;
  readonly sourceNo: string;
  readonly actor: string;
  readonly nameToNumber: ReadonlyMap<string, string>;
}

function postMigrationTx(ctx: PostBatchCtx, tx: MigrationTransaction): number | null {
  const hash = computeTransactionExternalHash(ctx.source, tx);
  const existing = ctx.db.prepare('SELECT ledger_entry_number FROM migration_imports WHERE external_hash = ?').get(hash);
  if (existing !== undefined) return null;
  const lines = tx.splits.map((s) => {
    const acctNum = ctx.nameToNumber.get(s.accountName.toLowerCase());
    if (acctNum === undefined) fail('IO', `Unresolved account mapping for ${s.accountName}`);
    return { account: acctNum, amountCents: s.amountCents, memo: s.memo };
  });
  const prop = ctx.books.propose(
    { date: tx.date, memo: tx.memo, lines, cites: [{ source: ctx.sourceNo, quote: `${ctx.source}:${tx.externalRef}` }] },
    ctx.actor,
  );
  const subj = ctx.books.subject(`proposal:${String(prop.id)}`);
  ctx.books.sign({ subject: subj.ref, role: 'approver', statement: `Approved ${ctx.source} migration`, contentHash: subj.contentHash }, ctx.actor);
  const posted = ctx.books.post(prop.id, ctx.actor);
  ctx.db.prepare('INSERT INTO migration_imports (external_hash, source, external_ref, ledger_entry_number, imported_at) VALUES (?, ?, ?, ?, ?)')
    .run(hash, ctx.source, tx.externalRef, posted.number, new Date().toISOString());
  return posted.number;
}

function openMigrationDb(booksPath: string): DatabaseSync {
  const storePath = migrationStorePath(booksPath);
  mkdirSync(dirname(storePath), { recursive: true });
  assertNotSymlink(storePath);
  const db = new DatabaseSync(storePath);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec(MIGRATION_SCHEMA_SQL);
  return db;
}

function postAllMigrationTxs(
  ctx: PostBatchCtx,
  transactions: readonly MigrationTransaction[],
): { readonly entryNumbers: number[]; readonly skippedDuplicateCount: number } {
  const entryNumbers: number[] = [];
  let skippedDuplicateCount = 0;
  for (const tx of transactions) {
    const entryNo = postMigrationTx(ctx, tx);
    if (entryNo === null) skippedDuplicateCount++;
    else entryNumbers.push(entryNo);
  }
  return { entryNumbers, skippedDuplicateCount };
}

/** Commits a migration idempotently into Books and verifies the post-import trial balance. */
export function commitMigration(
  books: Books,
  source: MigrationSource,
  rawInput: string | Uint8Array,
  opts: CommitMigrationOptions,
): MigrationCommitReport {
  const parsed = parseMigrationInput(source, rawInput, opts.openingDate ?? '2026-01-01');
  const { unmapped, nameToNumber } = resolveAccountMappings(books, collectAllAccounts(parsed));
  for (const u of unmapped) {
    books.addAccount({ number: u.suggestedCode, name: u.sourceName, class: u.suggestedClass }, opts.actor);
  }
  const db = openMigrationDb(opts.booksPath);
  try {
    const sourceNo = parsed.transactions.length > 0 ? attachMigrationSource(books, source, parsed.transactions.length, opts.actor) : '';
    const ctx: PostBatchCtx = { books, db, source, sourceNo, actor: opts.actor, nameToNumber };
    const { entryNumbers, skippedDuplicateCount } = postAllMigrationTxs(ctx, parsed.transactions);
    const tb = books.trialBalance();
    return {
      source,
      accountsCreated: unmapped.length,
      importedCount: entryNumbers.length,
      skippedDuplicateCount,
      entryNumbers,
      trialBalanceVerified: tb.balanced,
      trialBalanceDebitsCents: tb.totalDebitCents,
      trialBalanceCreditsCents: tb.totalCreditCents,
      sanitizedFieldCount: parsed.sanitizedFieldCount,
    };
  } finally {
    db.close();
  }
}
