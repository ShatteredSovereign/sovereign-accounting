/**
 * CLI handlers for Sovereign suite commands:
 * - `sa ingest <file>` (universal drop-anything file intake)
 * - `sa search <query>` (hybrid BM25 + exact-phrase client binder search)
 * - `sa suite-status` (status of all 8 integrated Sovereign suite modules)
 */
import { lstatSync, readFileSync } from 'node:fs';
import { fail } from '../core/errors.ts';
import { basename, resolve } from 'node:path';
import { ingestUniversalFile } from '../intake/universal.ts';
import { importGlBatch } from '../modules/index.ts';
import { buildBooksBinderIndex, probeSuiteStatus } from '../suite/index.ts';
import { json, UsageError, type Ctx, type Io } from './context.ts';
export {
  bankImportCommand,
  bankSimpleFinClaimCommand,
  bankSimpleFinStatusCommand,
  bankSimpleFinSyncCommand,
} from './bankCli.ts';

/** Runs `sa ingest <file>` without requiring an open Books ledger. */
export async function ingestNoBooksCommand(
  args: readonly string[],
  opts: Ctx['opts'],
  io: Io,
): Promise<number> {
  const filePath = args[0];
  if (filePath === undefined || filePath.trim() === '') {
    throw new UsageError('ingest needs a file path: sa ingest <file>');
  }
  const abs = resolve(filePath);
  if (lstatSync(abs).isSymbolicLink()) fail('NOT_ALLOWED', `refusing symlink input: ${abs}`);
  const bytes = new Uint8Array(readFileSync(abs));
  const result = await ingestUniversalFile(bytes, basename(abs));
  const summary = {
    filename: result.sniff.filename,
    kind: result.kind,
    extractorId: result.extractorId,
    delegated: result.delegated,
    sha256: result.sniff.sha256,
    fidelityScore: result.fidelityScore,
    reviewTier: result.reviewTier,
    reviewFlags: result.reviewFlags,
    flagged: result.flagged,
    transactionCount: result.bankTransactions.length,
    tableCount: result.tables.length,
    pdfBalanced: result.pdfStatement?.balanced ?? null,
  };
  if (opts.json) {
    io.out(json(summary));
  } else {
    io.out(
      `Ingested ${summary.filename} (${summary.kind}, ${summary.extractorId})\n` +
      `  SHA-256: ${summary.sha256}\n` +
      `  Fidelity: ${summary.fidelityScore}/100 (${summary.reviewTier}), Flags: ${summary.reviewFlags.length}\n` +
      `  Transactions: ${summary.transactionCount}, Tables: ${summary.tableCount}`,
    );
  }
  return 0;
}

/** Runs `sa suite-status` without requiring an open Books ledger. */
export async function suiteStatusNoBooksCommand(
  _args: readonly string[],
  opts: Ctx['opts'],
  io: Io,
): Promise<number> {
  const statuses = await probeSuiteStatus();
  if (opts.json) {
    io.out(json({ packages: statuses }));
  } else {
    const lines = statuses.map((s) => `  ${s.name.padEnd(34)} [${s.mode}]  ${s.role}`);
    io.out(`Sovereign Suite Integrations (${statuses.length}):\n${lines.join('\n')}`);
  }
  return 0;
}

/** Runs `sa search <query>` against the open Books ledger binder index. */
export function searchBinderCommand(c: Ctx): number {
  const query = c.args.join(' ').trim();
  if (query === '') {
    throw new UsageError('search needs a query: sa search <query>');
  }
  const index = buildBooksBinderIndex(c.books);
  const hits = index.search(query);
  if (c.opts.json) {
    c.io.out(json({ query, totalHits: hits.length, hits }));
  } else if (hits.length === 0) {
    c.io.out(`No binder matches for "${query}".`);
  } else {
    const lines = hits.map(
      (h) => `  [${h.score}] ${h.docId} (${h.sourceFile}, ${h.pageOrSheet}) — ${h.snippet}`,
    );
    c.io.out(`Binder search hits for "${query}" (${hits.length}):\n${lines.join('\n')}`);
  }
  return 0;
}

/** Runs `sa import-gl-batch <file> --as <handle>` to idempotently post a GL batch into Books. */
export function importGlBatchCommand(c: Ctx): number {
  const filePath = c.args[0];
  if (filePath === undefined || filePath.trim() === '') {
    throw new UsageError('import-gl-batch needs a file path: sa import-gl-batch <file> --as <handle>');
  }
  const actor = c.opts.as;
  if (typeof actor !== 'string' || actor.trim() === '') {
    throw new UsageError('import-gl-batch needs --as <human-handle>');
  }
  const abs = resolve(filePath);
  if (lstatSync(abs).isSymbolicLink()) fail('NOT_ALLOWED', `refusing symlink input: ${abs}`);
  const raw = readFileSync(abs, 'utf8');
  const result = importGlBatch(c.books, raw, { actor: actor.trim() });
  const serialized = {
    ...result,
    totalDebitsCents: result.totalDebitsCents.toString(),
    totalCreditsCents: result.totalCreditsCents.toString(),
  };
  if (c.opts.json) {
    c.io.out(json(serialized));
  } else if (result.skipped) {
    c.io.out(`Skipped duplicate GL batch ${result.batchId} (${result.sourceModule}); 0 entries posted.`);
  } else {
    const entries = result.postedEntryNumbers.map((n) => `je:${n}`).join(', ');
    c.io.out(`Imported GL batch ${result.batchId} (${result.sourceModule}): posted ${entries} (seal ${result.sealSha256.slice(0, 12)})`);
  }
  return 0;
}
