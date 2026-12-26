/**
 * CLI commands for Sovereign Portable Exchange v1.0:
 *   sa exchange export-handoff --out FILE [--year YYYY] [--as-of DATE]
 *   sa exchange import-handoff FILE [--out FILE]
 *   sa exchange export-aje AJES.json --out FILE [--year YYYY]
 *   sa exchange import-aje FILE [--file EXISTING.json] [--client CLIENT.json] [--out FILE]
 * All four work on files and never modify the books; imported AJEs are returned for review.
 */
import { resolve } from 'node:path';
import { Books } from '../core/books.ts';
import {
  booksToExchangeInput,
  exportClientBooksHandoff,
  exportCpaAjeReturn,
  importClientBooksHandoff,
  importCpaAjeReturn,
  serializeExchange,
  type ExchangeJournalEntry,
  type PriorYearLock,
} from '../exchange/index.ts';
import { readBytesNoSymlink, writeTextAtomic } from './atomicWriteCli.ts';
import { json, packageVersion, UsageError, type Ctx, type Io } from './context.ts';

type NoBooks = (args: readonly string[], opts: Ctx['opts'], io: Io) => number;

function str(opts: Ctx['opts'], key: string): string | undefined {
  const v = opts[key];
  return typeof v === 'string' && v.trim() !== '' ? v.trim() : undefined;
}

/** Usage text for the `sa exchange` command family. */
export const EXCHANGE_USAGE = [
  'Usage: sa exchange <subcommand> [options]',
  '  sa exchange export-handoff --out FILE [--year YYYY] [--date YYYY-MM-DD] [--entity NAME]',
  '  sa exchange import-handoff <handoff.json> [--out FILE] [--json]',
  '  sa exchange export-aje <ajes.json> --out FILE [--year YYYY] [--date YYYY-MM-DD]',
  '  sa exchange import-aje <aje-return.json> [--file EXISTING.json] [--client CLIENT.json] [--out FILE] [--json]',
].join('\n');

const FILE_ERROR_MESSAGES: ReadonlyMap<string, string> = new Map([
  ['ENOENT', 'file not found'],
  ['EACCES', 'cannot read file (permission denied)'],
  ['EPERM', 'cannot read file (permission denied)'],
]);

function toReadUsageError(path: string, err: unknown): UsageError {
  if (err instanceof UsageError) return err;
  const code = (err as NodeJS.ErrnoException).code;
  const prefix = code === undefined ? undefined : FILE_ERROR_MESSAGES.get(code);
  if (prefix !== undefined) return new UsageError(`${prefix}: ${path}`);
  const detail = err instanceof Error ? err.message : String(err);
  return new UsageError(`cannot read ${path}: ${detail}`);
}

function readJsonText(path: string): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(readBytesNoSymlink(resolve(path)));
  } catch (err) {
    throw toReadUsageError(path, err);
  }
}

function parseJsonText(path: string): unknown {
  const text = readJsonText(path);
  try {
    return JSON.parse(text);
  } catch {
    throw new UsageError(`${path} is not valid JSON`);
  }
}

function readJsonObject(path: string): Record<string, unknown> {
  const parsed = parseJsonText(path);
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) throw new UsageError(`${path} must contain a JSON object`);
  return parsed as Record<string, unknown>;
}

interface EmitPayload {
  readonly text: string;
  readonly summary: unknown;
  readonly message: string;
}

function emit(opts: Ctx['opts'], io: Io, payload: EmitPayload): number {
  const outPath = str(opts, 'out');
  const { text, summary, message } = payload;
  if (outPath !== undefined) writeTextAtomic(resolve(outPath), text);
  io.out(opts.json ? json(summary) : message + (outPath === undefined ? '\n' + text : ''));
  return 0;
}

function fiscalYear(opts: Ctx['opts'], fallbackDate: string): number {
  const raw = str(opts, 'year') ?? str(opts, 'tax-year') ?? fallbackDate.slice(0, 4);
  if (!/^[0-9]{4}$/.test(raw)) throw new UsageError('--year must be a four-digit year');
  return Number(raw);
}

function exportedAt(opts: Ctx['opts']): string {
  const raw = str(opts, 'date');
  if (raw === undefined) return new Date().toISOString().replace(/\.[0-9]{3}Z$/, 'Z');
  if (!/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(raw)) throw new UsageError('--date must be YYYY-MM-DD');
  return `${raw}T00:00:00Z`;
}

function warningsText(warnings: readonly string[]): string {
  return warnings.length === 0 ? '' : '\n' + warnings.map((w) => `  warning: ${w}`).join('\n');
}

const exportHandoff: NoBooks = (_args, opts, io) => {
  const books = Books.open(resolve(str(opts, 'books') ?? 'books.sqlite'));
  try {
    const input = booksToExchangeInput(books);
    const at = exportedAt(opts);
    const envelope = exportClientBooksHandoff({
      ...input,
      producerVersion: packageVersion(),
      exportedAt: at,
      fiscalYear: fiscalYear(opts, at),
      entityName: str(opts, 'entity') ?? input.entityName,
    });
    return emit(opts, io, { text: serializeExchange(envelope), summary: envelope, message:
      `Exported client books handoff (${envelope.core.journalEntries.length} entries, sha256 ${envelope.integritySha256})${str(opts, 'out') === undefined ? '' : ' to ' + String(str(opts, 'out'))}` });
  } finally {
    books.close();
  }
};

const importHandoff: NoBooks = (args, opts, io) => {
  const file = args[0];
  if (file === undefined) throw new UsageError('missing <handoff.json>');
  const result = importClientBooksHandoff(readJsonText(file));
  return emit(opts, io, { text: serializeExchange(result.envelope), summary: result, message:
    `Imported client books handoff from ${result.envelope.producerApp} ${result.envelope.producerVersion} (schema 1.${result.envelope.schemaMinor}): ${result.accounts.length} accounts, ${result.journalEntries.length} entries, integrity OK${warningsText(result.compatibilityWarnings)}` });
};

function lockFrom(value: unknown): PriorYearLock | undefined {
  if (value === undefined) return undefined;
  return value as PriorYearLock;
}

const exportAje: NoBooks = (args, opts, io) => {
  const file = args[0];
  if (file === undefined) throw new UsageError('missing <ajes.json> ({ entityName, accounts, adjustingEntries, priorYearLock? })');
  const spec = readJsonObject(file);
  const at = exportedAt(opts);
  const lock = lockFrom(spec['priorYearLock']);
  const envelope = exportCpaAjeReturn({
    producerVersion: packageVersion(),
    exportedAt: at,
    fiscalYear: fiscalYear(opts, at),
    entityName: str(opts, 'entity') ?? (typeof spec['entityName'] === 'string' ? spec['entityName'] : ''),
    accounts: (spec['accounts'] ?? []) as never[],
    adjustingEntries: (spec['adjustingEntries'] ?? []) as never[],
    ...(lock === undefined ? {} : { priorYearLock: lock }),
  });
  return emit(opts, io, { text: serializeExchange(envelope), summary: envelope, message:
    `Exported CPA AJE return (${envelope.core.journalEntries.length} AJEs, schema 1.0, sha256 ${envelope.integritySha256})${str(opts, 'out') === undefined ? '' : ' to ' + String(str(opts, 'out'))}` });
};

function entriesFromFile(path: string | undefined, key: string): ExchangeJournalEntry[] | undefined {
  if (path === undefined) return undefined;
  const obj = parseJsonText(path);
  const rec = (typeof obj === 'object' && obj !== null ? obj : {}) as Record<string, unknown>;
  const core = rec['core'] as Record<string, unknown> | undefined;
  const list = Array.isArray(obj) ? obj : (rec[key] ?? core?.['journalEntries']);
  if (!Array.isArray(list)) throw new UsageError(`${path} has no ${key} array`);
  return list as ExchangeJournalEntry[];
}

const importAje: NoBooks = (args, opts, io) => {
  const file = args[0];
  if (file === undefined) throw new UsageError('missing <aje-return.json>');
  const existing = entriesFromFile(str(opts, 'file'), 'existingAjes');
  const client = entriesFromFile(str(opts, 'client'), 'journalEntries');
  const result = importCpaAjeReturn(readJsonText(file), {
    ...(existing === undefined ? {} : { existingAjes: existing }),
    ...(client === undefined ? {} : { clientJournalEntries: client }),
  });
  const lockText = result.priorYearLock === null ? 'none' : `through ${result.priorYearLock.lockedThroughDate}${result.priorYearLockApplied ? ' (from CPA)' : ''}`;
  return emit(opts, io, { text: json(result), summary: result, message:
    `Imported CPA AJE return: ${result.acceptedAjes.length} new AJE(s), ${result.skippedDuplicateIds.length} duplicate(s) skipped, Prior-Year Hard Lock ${lockText}. Review and propose the AJEs; nothing was posted.${warningsText(result.compatibilityWarnings)}` });
};

const exchangeUsage: NoBooks = (args, _opts, io) => {
  const sub = args[0];
  const header = sub === undefined ? 'missing exchange subcommand' : `unknown exchange subcommand: ${sub}`;
  io.err(`${header}\n\n${EXCHANGE_USAGE}`);
  return 2;
};

/** Exchange subcommands registered as commands that manage their own books access. */
export const EXCHANGE_NO_BOOKS: readonly (readonly [string, NoBooks])[] = [
  ['exchange', exchangeUsage],
  ['exchange export-handoff', exportHandoff],
  ['exchange import-handoff', importHandoff],
  ['exchange export-aje', exportAje],
  ['exchange import-aje', importAje],
];
