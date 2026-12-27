/**
 * CLI handlers for SimpleFIN BYO-Token claim/sync and hash-deduped bank statement import.
 * Setup Tokens and Access URLs are never printed.
 */
import { lstatSync, readFileSync } from 'node:fs';
import { basename, resolve } from 'node:path';
import { fail } from '../core/errors.ts';
import {
  defaultSimpleFinSyncWindow,
  ensureBankFeedSource,
  importBankFeedTransactions,
  writeSimpleFinSnapshot,
  isoDateToEndEpoch,
  isoDateToStartEpoch,
} from '../intake/bank-feed/import.ts';
import { bankFeedFromStatementFile, isBankStatementFilename } from '../intake/bank-feed/normalize.ts';
import { safeBankFeedErrorMessage } from '../intake/bank-feed/redact.ts';
import { defaultSimpleFinPolicy } from '../intake/bank-feed/ssrf.ts';
import { claimSimpleFinSetupToken, syncSimpleFinTransactions } from '../intake/simplefin/client.ts';
import { hasSimpleFinAccessUrl, simpleFinClaimedAt } from '../intake/simplefin/store.ts';
import { json, need, opt, UsageError, type Ctx } from './context.ts';

function rethrowCliError(err: unknown, code: 'INVALID_INPUT' | 'IO'): never {
  if (err instanceof UsageError) throw err;
  fail(code, safeBankFeedErrorMessage(err));
}

function booksPathOf(c: Ctx): string {
  return resolve(c.opts.books);
}

function bankAccountOf(c: Ctx): string {
  return opt(c, 'bank-account') ?? '1000';
}

function offsetAccountSpread(c: Ctx): { offsetAccount: string } | Record<string, never> {
  const offset = opt(c, 'offset-account');
  return offset === undefined ? {} : { offsetAccount: offset };
}

function printImportResult(c: Ctx, result: { importedCount: number; skippedDuplicateCount: number; batchId: string }): number {
  if (c.opts.json) {
    c.io.out(json(result));
  } else {
    c.io.out(
      `importedCount ${String(result.importedCount)}\n` +
      `skippedDuplicateCount ${String(result.skippedDuplicateCount)}\n` +
      `batchId ${result.batchId}`,
    );
  }
  return 0;
}

function readSetupToken(c: Ctx): string {
  const fromOpt = opt(c, 'token');
  if (fromOpt !== undefined && fromOpt.trim() !== '') return fromOpt.trim();
  const positional = c.args[0];
  if (positional !== undefined && positional.trim() !== '') return positional.trim();
  throw new UsageError('bank simplefin claim needs a Setup Token: sa bank simplefin claim --token <base64>');
}

function syncWindow(c: Ctx): { startEpoch: number; endEpoch: number } {
  const start = opt(c, 'start') ?? opt(c, 'from');
  const end = opt(c, 'end') ?? opt(c, 'to');
  if (start === undefined && end === undefined) return defaultSimpleFinSyncWindow();
  if (start === undefined || end === undefined) {
    throw new UsageError('bank simplefin sync needs both --start/--from and --end/--to as YYYY-MM-DD');
  }
  return { startEpoch: isoDateToStartEpoch(start), endEpoch: isoDateToEndEpoch(end) };
}

function refuseSymlink(path: string): void {
  if (lstatSync(path).isSymbolicLink()) fail('NOT_ALLOWED', `refusing symlink input: ${path}`);
}

/** `sa bank simplefin claim --token <base64>` */
export async function bankSimpleFinClaimCommand(c: Ctx): Promise<number> {
  try {
    const result = await claimSimpleFinSetupToken(booksPathOf(c), readSetupToken(c), defaultSimpleFinPolicy(process.env));
    if (c.opts.json) c.io.out(json({ claimed: true, claimedAt: result.claimedAt }));
    else c.io.out(`SimpleFIN Access URL stored (encrypted). claimedAt ${result.claimedAt}`);
    return 0;
  } catch (err) {
    rethrowCliError(err, 'INVALID_INPUT');
  }
}

/** `sa bank simplefin sync` */
export async function bankSimpleFinSyncCommand(c: Ctx): Promise<number> {
  const by = need(c, 'as', '<handle>');
  try {
    const synced = await syncSimpleFinTransactions(booksPathOf(c), syncWindow(c), defaultSimpleFinPolicy(process.env));
    const sourceNo = ensureBankFeedSource(c.books, writeSimpleFinSnapshot(synced.payload), by);
    const result = importBankFeedTransactions(synced.transactions, {
      books: c.books,
      booksPath: booksPathOf(c),
      actor: by,
      bankAccount: bankAccountOf(c),
      sourceNo,
      ...offsetAccountSpread(c),
    });
    return printImportResult(c, result);
  } catch (err) {
    rethrowCliError(err, 'IO');
  }
}

/** `sa bank simplefin status` — never prints the Access URL. */
export function bankSimpleFinStatusCommand(c: Ctx): number {
  const claimed = hasSimpleFinAccessUrl(booksPathOf(c));
  const claimedAt = simpleFinClaimedAt(booksPathOf(c));
  const payload = { claimed, claimedAt };
  if (c.opts.json) c.io.out(json(payload));
  else c.io.out(claimed ? `SimpleFIN claimed at ${claimedAt ?? 'unknown'}` : 'SimpleFIN is not claimed');
  return 0;
}

/** `sa bank import <file>` for .ofx .qfx .qbo .csv with hash-dedupe. */
export function bankImportCommand(c: Ctx): number {
  const fileArg = c.args[0];
  if (fileArg === undefined || fileArg.trim() === '') {
    throw new UsageError('bank import needs a file: sa bank import <file.ofx|qfx|qbo|csv>');
  }
  const by = need(c, 'as', '<handle>');
  const abs = resolve(fileArg);
  refuseSymlink(abs);
  const filename = basename(abs);
  if (!isBankStatementFilename(filename)) {
    fail('INVALID_INPUT', 'bank import supports .ofx, .qfx, .qbo, and .csv files');
  }
  const bytes = new Uint8Array(readFileSync(abs));
  const sourceNo = ensureBankFeedSource(c.books, abs, by);
  const rows = bankFeedFromStatementFile(bytes, filename, bankAccountOf(c));
  const result = importBankFeedTransactions(rows, {
    books: c.books,
    booksPath: booksPathOf(c),
    actor: by,
    bankAccount: bankAccountOf(c),
    sourceNo,
    ...offsetAccountSpread(c),
  });
  return printImportResult(c, result);
}
