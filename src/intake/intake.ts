/**
 * Intake: files and folders in, source documents and proposed entries out.
 *
 * For each file: refuse symbolic links and anything that is not a PDF, an image or a CSV; hash it;
 * skip it if the books already hold those exact bytes; otherwise copy it into the read-only,
 * content-addressed store and record a source document. A bank or card CSV is then read from the
 * stored copy (never the original, so every citation points at exactly the bytes that were parsed)
 * and each row becomes a PROPOSED entry: the bank or card account against an offset account the
 * person chooses, usually a suspense account to re-code. Nothing is posted; a human signs and posts.
 *
 * Each file is one transaction, so a folder with one bad file still takes in the rest, and a file is
 * either fully recorded with all its proposals or not at all.
 */
import { lstatSync, readdirSync, readFileSync } from 'node:fs';
import { basename, join, relative, resolve, sep } from 'node:path';
import type { Books, SourceDoc } from '../core/books.ts';
import type { Json } from '../core/canonical.ts';
import { fail, SaError } from '../core/errors.ts';
import type { Provenance } from '../core/events.ts';
import { hashFile, toHex } from '../core/hash.ts';
import { detectMediaType, resolveStoredPath, safeOriginalName } from '../core/source-docs.ts';
import type { DateOrder } from './bank-csv/dates.ts';
import { parseBankCsv, type BankStatement } from './bank-csv/parse.ts';
import { readCardPdfStatement } from './card-pdf.ts';
import { scanStatementRows } from './sanitize-rows.ts';
import {
  bankRowToIntake,
  cardRowToIntake,
  cardStatementAsBank,
  identityChecks,
  prepareStatementRows,
  proposeIntakeRows,
} from './statement-rows.ts';
import { assertTaxYear } from './tax-year-split.ts';

/** Identifier and version of the bank CSV extractor, recorded with every extraction it makes. */
export const EXTRACTOR_ID = 'bank-csv@1';
/** Identifier and version of the credit-card PDF extractor. */
export const CARD_PDF_EXTRACTOR_ID = 'card-pdf@1';
/** Bigger files are refused before anything is copied. */
export const MAX_INTAKE_BYTES = 100 * 1024 * 1024;
/** Most files one intake call takes in from a folder; larger folders are refused before anything is copied. */
export const MAX_INTAKE_FILES = 10_000;
const MAX_DEPTH = 32;

/** What intake decided a file is, from its bytes: a bank or card CSV, a PDF, or an image. */
export type DocKind = 'bank_csv' | 'pdf' | 'image';

/** Options for intake. Without both bankAccount and offsetAccount, CSV files are stored as source documents but produce no proposals. profile forces a bank profile and dateOrder forces the date order. */
export interface IntakeOptions {
  /** Handle of the actor doing the intake; any kind may, since intake only stores and proposes. */
  readonly by: string;
  /** Account the CSV's rows move (the bank or card account). Needed, with offsetAccount, to propose. */
  readonly bankAccount?: string;
  /** The other side of every proposed entry, usually a suspense or "uncategorised" account. */
  readonly offsetAccount?: string;
  readonly profile?: string;
  readonly dateOrder?: DateOrder;
  readonly provenance?: Provenance;
  /** When set, only rows whose txn_date falls in this tax year are proposed. */
  readonly taxYear?: number;
}

/** The outcome for one file: added, duplicate (same bytes already stored) or skipped (with reason), the source number it became, the proposal range it produced, and the parsed statement with its checks. */
export interface IntakeItem {
  /** The path as found, relative to the folder taken in (or the file name for a single file). */
  readonly path: string;
  readonly status: 'added' | 'duplicate' | 'skipped';
  readonly kind: DocKind | null;
  readonly source: string | null;
  readonly sha256: string | null;
  readonly reason: string | null;
  readonly proposals: { readonly first: number; readonly last: number } | null;
  readonly notes: readonly string[];
  readonly statement: BankStatement | null;
}

const IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/tiff', 'image/webp', 'image/heic']);
/** Human-readable list of the file types intake accepts; anything else is skipped with a reason. */
export const SUPPORTED = 'PDF, CSV and images (PNG, JPEG, GIF, TIFF, WEBP, HEIC)';

/** Take a file or folder into the books: store each supported file read-only, skip exact duplicates, and turn each bank or card CSV row into a PROPOSED entry when both accounts are given. Returns one IntakeItem per file; nothing is posted. */
export function intake(books: Books, target: string, options: IntakeOptions): IntakeItem[] {
  const accounts = checkAccounts(books, options);
  if (options.taxYear !== undefined) assertTaxYear(options.taxYear);
  books.actor(options.by);
  const root = resolve(target);
  const found = collect(books, root);
  return found.map((f) => (f.skip !== null ? skipped(f.rel, f.skip) : intakeFile({ books, options, accounts }, f.abs, f.rel)));
}

interface Found { readonly abs: string; readonly rel: string; readonly skip: string | null }

function collect(books: Books, root: string): Found[] {
  let st;
  try {
    st = lstatSync(root);
  } catch {
    return fail('NOT_FOUND', 'nothing at ' + root);
  }
  const name = safeOriginalName(basename(root));
  if (st.isSymbolicLink()) return [{ abs: root, rel: name, skip: 'symbolic link; pass the real file or folder' }];
  if (!st.isDirectory()) return [{ abs: root, rel: name, skip: excluded(books, root) }];
  const out: Found[] = [];
  walk({ books, root, out }, root, 0);
  return out;
}

/** Why the file system refused to look at a path, or null when the error is not the file system's. */
function fsProblem(err: unknown): string | null {
  const code = (err as NodeJS.ErrnoException | null)?.code;
  if (typeof code !== 'string') return null;
  if (code === 'EACCES' || code === 'EPERM') return 'cannot be read (permission denied)';
  if (code === 'ENOENT') return 'disappeared while the folder was being read';
  return 'cannot be read (' + code + ')';
}

const BYTES_PER_MIB = 1024 * 1024;
const MAX_REPORTED_ERRORS = 5;

interface WalkCtx {
  readonly books: Books;
  readonly root: string;
  readonly out: Found[];
}

interface IntakeFileCtx {
  readonly books: Books;
  readonly options: IntakeOptions;
  readonly accounts: Accounts | null;
}

function readDirSorted(ctx: WalkCtx, dir: string): string[] | null {
  try {
    return readdirSync(dir).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  } catch (err) {
    const why = fsProblem(err);
    if (why === null) throw err;
    ctx.out.push({ abs: dir, rel: displayPath(relative(ctx.root, dir)) || '.', skip: 'folder ' + why });
    return null;
  }
}

function statEntry(ctx: WalkCtx, abs: string, rel: string): NonNullable<ReturnType<typeof lstatSync>> | null {
  try {
    return lstatSync(abs);
  } catch (err) {
    const why = fsProblem(err);
    if (why === null) throw err;
    ctx.out.push({ abs, rel, skip: why });
    return null;
  }
}

function classifyDirEntry(ctx: WalkCtx, dir: string, name: string, depth: number): void {
  const abs = join(dir, name);
  const rel = displayPath(relative(ctx.root, abs));
  const st = statEntry(ctx, abs, rel);
  if (st === null) return;
  if (name.startsWith('.')) {
    ctx.out.push({ abs, rel, skip: st.isDirectory() ? 'hidden folder; not searched' : 'hidden file' });
    return;
  }
  if (st.isSymbolicLink()) {
    ctx.out.push({ abs, rel, skip: 'symbolic link; links are never followed' });
    return;
  }
  if (st.isDirectory()) {
    descendDir(ctx, abs, rel, depth);
    return;
  }
  ctx.out.push({ abs, rel, skip: st.isFile() ? excluded(ctx.books, abs) : 'not a regular file' });
}

function descendDir(ctx: WalkCtx, abs: string, rel: string, depth: number): void {
  if (excluded(ctx.books, abs) !== null) return;
  if (depth + 1 > MAX_DEPTH) ctx.out.push({ abs, rel, skip: 'folder nested too deeply' });
  else walk(ctx, abs, depth + 1);
}

function walk(ctx: WalkCtx, dir: string, depth: number): void {
  const names = readDirSorted(ctx, dir);
  if (names === null) return;
  for (const name of names) {
    if (ctx.out.length >= MAX_INTAKE_FILES) {
      fail('INVALID_INPUT', 'more than ' + String(MAX_INTAKE_FILES) + ' files; take in one folder at a time');
    }
    classifyDirEntry(ctx, dir, name, depth);
  }
}

/** A path for people to read: forward slashes, and each part cleaned like a stored file name. */
function displayPath(rel: string): string {
  return rel.split(sep).map((part) => safeOriginalName(part)).join('/');
}

/** The books' own files are never taken in as evidence of themselves. */
function excluded(books: Books, abs: string): string | null {
  const sources = resolve(books.dir, 'sources');
  if (abs === sources || abs.startsWith(sources + sep)) return "inside the books' own sources folder";
  const db = resolve(books.path);
  if ([db, db + '-wal', db + '-shm', db + '-journal'].includes(abs)) return 'the books file itself';
  return null;
}

function skipped(rel: string, reason: string, kind: DocKind | null = null): IntakeItem {
  return { path: rel, status: 'skipped', kind, source: null, sha256: null, reason, proposals: null, notes: [], statement: null };
}

/** The bytes decide the kind; the extension only names text files (the core's media sniffing). */
function kindOf(abs: string): { kind: DocKind } | { unsupported: string } {
  const type = detectMediaType(abs);
  if (type === 'application/pdf') return { kind: 'pdf' };
  if (IMAGE_TYPES.has(type)) return { kind: 'image' };
  if (type === 'text/csv') return { kind: 'bank_csv' };
  return { unsupported: 'unsupported type (' + type + '); supported: ' + SUPPORTED };
}

function checkFileSize(abs: string, rel: string): IntakeItem | null {
  const size = lstatSync(abs).size;
  if (size === 0) return skipped(rel, 'empty file');
  if (size > MAX_INTAKE_BYTES) return skipped(rel, 'larger than ' + String(MAX_INTAKE_BYTES / BYTES_PER_MIB) + ' MiB');
  return null;
}

function storeNewFile(ctx: IntakeFileCtx, abs: string, rel: string, kind: DocKind): IntakeItem {
  return ctx.books.batch(() => {
    const revisions = ctx.books.sourcesNamed(safeOriginalName(basename(abs))).map((s) => s.displayNo);
    const prov = ctx.options.provenance === undefined ? {} : { provenance: ctx.options.provenance };
    const src = ctx.books.addSource({ path: abs, ...prov }, ctx.options.by);
    const notes = revisions.length === 0
      ? []
      : ['same file name as ' + revisions.join(', ') + ' but different content: possibly a revised copy; a person decides which counts'];
    const read = readStored(ctx, src, kind);
    return {
      path: rel, status: 'added' as const, kind, source: src.displayNo, sha256: src.sha256,
      reason: null, proposals: read.proposals, notes: [...notes, ...read.notes], statement: read.statement,
    };
  });
}

function handleIntakeError(err: unknown, rel: string, kind: DocKind | null): IntakeItem {
  if (err instanceof SaError) return skipped(rel, err.message, kind);
  const why = fsProblem(err);
  if (why !== null) return skipped(rel, why, kind);
  throw err;
}

function intakeFile(ctx: IntakeFileCtx, abs: string, rel: string): IntakeItem {
  let kind: DocKind | null = null;
  try {
    const sizeSkip = checkFileSize(abs, rel);
    if (sizeSkip !== null) return sizeSkip;
    const sniffed = kindOf(abs);
    if ('unsupported' in sniffed) return skipped(rel, sniffed.unsupported);
    kind = sniffed.kind;
    const sha = toHex(hashFile(abs).sha256);
    const existing = ctx.books.sourceBySha256(sha);
    if (existing !== null) return duplicate(ctx, rel, kind, existing);
    return storeNewFile(ctx, abs, rel, kind);
  } catch (err) {
    return handleIntakeError(err, rel, kind);
  }
}

function referenceOnly(kind: DocKind): Read {
  const what = kind === 'pdf' ? 'a PDF' : 'an image';
  return { proposals: null, statement: null, notes: ['stored as ' + what + ' source that proposals can cite; text is not read from it yet (OCR comes in a later phase)'] };
}

function duplicate(ctx: IntakeFileCtx, rel: string, kind: DocKind, src: SourceDoc): IntakeItem {
  const base = { path: rel, status: 'duplicate' as const, kind, source: src.displayNo, sha256: src.sha256, reason: null };
  const note = 'same bytes as ' + src.displayNo + ' (' + src.originalName + '); nothing new was stored';
  if ((kind !== 'bank_csv' && kind !== 'pdf') || ctx.accounts === null || ctx.books.extractions(src.displayNo).length > 0) {
    return { ...base, proposals: null, notes: [note], statement: null };
  }
  const read = ctx.books.batch(() => readStored(ctx, src, kind));
  return { ...base, proposals: read.proposals, notes: [note, ...read.notes], statement: read.statement };
}

function readStored(ctx: IntakeFileCtx, src: SourceDoc, kind: DocKind): Read {
  if (kind === 'bank_csv') return extract(ctx, src);
  if (kind === 'pdf') return extractPdf(ctx, src);
  return referenceOnly(kind);
}

interface Read { readonly proposals: { first: number; last: number } | null; readonly notes: string[]; readonly statement: BankStatement | null }

function parseStoredStatement(ctx: IntakeFileCtx, src: SourceDoc): { st: BankStatement } | { error: string } {
  try {
    const bytes = readFileSync(resolveStoredPath(ctx.books.dir, src.storedPath));
    const opts = {
      ...(ctx.options.profile === undefined ? {} : { profile: ctx.options.profile }),
      ...(ctx.options.dateOrder === undefined ? {} : { dateOrder: ctx.options.dateOrder }),
    };
    return { st: parseBankCsv(bytes, opts) };
  } catch (err) {
    if (!(err instanceof SaError)) throw err;
    return { error: 'stored, but not read as a bank or card CSV: ' + err.message };
  }
}

function proposePreparedRows(
  ctx: IntakeFileCtx,
  src: SourceDoc,
  st: BankStatement,
  accounts: Accounts,
  extractor: string,
  rows: ReturnType<typeof bankRowToIntake>[],
): Read {
  const prepared = prepareStatementRows(ctx.books, rows, ctx.options.taxYear);
  const notes = [...prepared.notes];
  const proposals = prepared.propose.length === 0
    ? null
    : proposeIntakeRows(ctx.books, src, prepared.propose, accounts, ctx.options.by);
  ctx.books.recordExtraction(
    {
      source: src.displayNo,
      extractor,
      profile: st.profile,
      rowCount: st.rows.length,
      proposals,
      checks: identityChecks(prepared, extractionReport(st)),
    },
    ctx.options.by,
  );
  if (prepared.propose.length === 0) notes.push('no rows left to propose after dedupe and tax-year cutoff');
  return { proposals, statement: st, notes };
}

function finishExtract(
  ctx: IntakeFileCtx,
  src: SourceDoc,
  st: BankStatement,
  notes: string[],
  extractor: string,
  rows: ReturnType<typeof bankRowToIntake>[],
): Read {
  if (st.errorCount > 0) {
    const sample = st.errors.slice(0, MAX_REPORTED_ERRORS).map((e) => 'line ' + String(e.line) + ': ' + e.message).join('; ');
    notes.push(String(st.errorCount) + ' row(s) could not be read, so no entries were proposed from this file: ' + sample);
    return { proposals: null, statement: st, notes };
  }
  if (st.rows.length === 0) return { proposals: null, statement: st, notes: [...notes, 'no transaction rows found'] };
  if (ctx.accounts === null) {
    return { proposals: null, statement: st, notes: [...notes, String(st.rows.length) + ' rows read; run intake again with --bank-account and --offset-account to propose entries'] };
  }
  const proposed = proposePreparedRows(ctx, src, st, ctx.accounts, extractor, rows);
  return { ...proposed, notes: [...notes, ...proposed.notes] };
}

function extract(ctx: IntakeFileCtx, src: SourceDoc): Read {
  const parsed = parseStoredStatement(ctx, src);
  if ('error' in parsed) return { proposals: null, statement: null, notes: [parsed.error] };
  const { st } = parsed;
  const notes = [...st.assumptions, ...scanStatementRows(st)];
  return finishExtract(ctx, src, st, notes, EXTRACTOR_ID, st.rows.map(bankRowToIntake));
}

function extractPdf(ctx: IntakeFileCtx, src: SourceDoc): Read {
  const stored = resolveStoredPath(ctx.books.dir, src.storedPath);
  try {
    const bytes = readFileSync(stored);
    const read = readCardPdfStatement(bytes, stored);
    if (read.statement.rows.length === 0 && read.statement.errors.length === 0) return referenceOnly('pdf');
    const st = cardStatementAsBank(read.statement);
    const notes = [
      ...st.assumptions,
      `read ${String(st.rows.length)} credit-card row(s) from PDF via ${read.extractorId}; txn_date and post_date kept`,
    ];
    return finishExtract(ctx, src, st, notes, CARD_PDF_EXTRACTOR_ID, read.statement.rows.map(cardRowToIntake));
  } catch (err) {
    if (!(err instanceof SaError)) throw err;
    return {
      proposals: null,
      statement: null,
      notes: ['stored as a PDF source that proposals can cite; text is not read from it yet (OCR comes in a later phase)'],
    };
  }
}

/** What the journal keeps about one extraction: the layout, the guesses and the checks. */
export function extractionReport(st: BankStatement): Json {
  return JSON.parse(JSON.stringify({
    profile: st.profile, encoding: st.encoding, headerLine: st.headerLine, dateOrder: st.dateOrder, dateOrderAssumed: st.dateOrderAssumed,
    assumptions: st.assumptions, skipped: st.skipped, skippedCount: st.skippedCount, ...st.checks,
  })) as Json;
}

interface Accounts { readonly bank: string; readonly offset: string }

function requireAccount(all: ReturnType<Books['accounts']>, number: string): ReturnType<Books['accounts']>[number] {
  const found = all.find((a) => a.number === number);
  if (!found) fail('NOT_FOUND', 'no account ' + number);
  return found;
}

function checkAccounts(books: Books, o: IntakeOptions): Accounts | null {
  if (o.bankAccount === undefined && o.offsetAccount === undefined) return null;
  if (o.bankAccount === undefined || o.offsetAccount === undefined) {
    fail('INVALID_INPUT', 'give both --bank-account and --offset-account, or neither');
  }
  const all = books.accounts();
  const bank = requireAccount(all, o.bankAccount);
  const offset = requireAccount(all, o.offsetAccount);
  if (bank.class !== 'A' && bank.class !== 'L') {
    fail('INVALID_INPUT', 'the bank account must be an asset (bank) or a liability (credit card), not class ' + bank.class);
  }
  if (bank.number === offset.number) fail('INVALID_INPUT', 'the bank account and the offset account must differ');
  return { bank: bank.number, offset: offset.number };
}
