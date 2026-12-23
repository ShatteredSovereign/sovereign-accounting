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

/** Identifier and version of the bank CSV extractor, recorded with every extraction it makes. */
export const EXTRACTOR_ID = 'bank-csv@1';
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
  books.actor(options.by);
  const root = resolve(target);
  const found = collect(books, root);
  return found.map((f) => (f.skip !== null ? skipped(f.rel, f.skip) : intakeFile(books, f.abs, f.rel, options, accounts)));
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
  walk(books, root, root, 0, out);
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

function walk(books: Books, root: string, dir: string, depth: number, out: Found[]): void {
  let names: string[];
  try {
    names = readdirSync(dir).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  } catch (err) {
    // One unreadable folder is reported and skipped, like one bad file; it does not stop the rest.
    const why = fsProblem(err);
    if (why === null) throw err;
    out.push({ abs: dir, rel: displayPath(relative(root, dir)) || '.', skip: 'folder ' + why });
    return;
  }
  for (const name of names) {
    if (out.length >= MAX_INTAKE_FILES) fail('INVALID_INPUT', 'more than ' + String(MAX_INTAKE_FILES) + ' files; take in one folder at a time');
    const abs = join(dir, name);
    const rel = displayPath(relative(root, abs));
    let st;
    try {
      st = lstatSync(abs);
    } catch (err) {
      const why = fsProblem(err);
      if (why === null) throw err;
      out.push({ abs, rel, skip: why });
      continue;
    }
    if (name.startsWith('.')) out.push({ abs, rel, skip: st.isDirectory() ? 'hidden folder; not searched' : 'hidden file' });
    else if (st.isSymbolicLink()) out.push({ abs, rel, skip: 'symbolic link; links are never followed' });
    else if (st.isDirectory()) {
      if (excluded(books, abs) !== null) continue;
      if (depth + 1 > MAX_DEPTH) out.push({ abs, rel, skip: 'folder nested too deeply' });
      else walk(books, root, abs, depth + 1, out);
    } else if (st.isFile()) out.push({ abs, rel, skip: excluded(books, abs) });
    else out.push({ abs, rel, skip: 'not a regular file' });
  }
}

/** A path for people to read: forward slashes, and each part cleaned like a stored file name, so a
 *  name with a line break or a direction override cannot forge lines in the intake report. */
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

function intakeFile(books: Books, abs: string, rel: string, options: IntakeOptions, accounts: Accounts | null): IntakeItem {
  let kind: DocKind | null = null;
  try {
    const size = lstatSync(abs).size;
    if (size === 0) return skipped(rel, 'empty file');
    if (size > MAX_INTAKE_BYTES) return skipped(rel, 'larger than ' + String(MAX_INTAKE_BYTES / 1024 / 1024) + ' MiB');
    const sniffed = kindOf(abs);
    if ('unsupported' in sniffed) return skipped(rel, sniffed.unsupported);
    kind = sniffed.kind;
    const k = sniffed.kind;
    const sha = toHex(hashFile(abs).sha256);
    const existing = books.sourceBySha256(sha);
    if (existing) return duplicate(books, rel, k, existing, options, accounts);
    const revisions = books.sourcesNamed(safeOriginalName(abs)).map((s) => s.displayNo);
    return books.batch(() => {
      const src = books.addSource({ path: abs, ...(options.provenance === undefined ? {} : { provenance: options.provenance }) }, options.by);
      const notes = revisions.length === 0 ? [] : ['same file name as ' + revisions.join(', ') + ' but different content: possibly a revised copy; a person decides which counts'];
      const read = k === 'bank_csv' ? extract(books, src, options, accounts) : referenceOnly(k);
      return { path: rel, status: 'added' as const, kind, source: src.displayNo, sha256: src.sha256, reason: null, proposals: read.proposals, notes: [...notes, ...read.notes], statement: read.statement };
    });
  } catch (err) {
    if (err instanceof SaError) return skipped(rel, err.message, kind);
    // A file the operating system will not let us read is one bad file, not a reason to stop the folder.
    const why = fsProblem(err);
    if (why !== null) return skipped(rel, why, kind);
    throw err;
  }
}

function referenceOnly(kind: DocKind): Read {
  const what = kind === 'pdf' ? 'a PDF' : 'an image';
  return { proposals: null, statement: null, notes: ['stored as ' + what + ' source that proposals can cite; text is not read from it yet (OCR comes in a later phase)'] };
}

function duplicate(books: Books, rel: string, kind: DocKind, src: SourceDoc, options: IntakeOptions, accounts: Accounts | null): IntakeItem {
  const base = { path: rel, status: 'duplicate' as const, kind, source: src.displayNo, sha256: src.sha256, reason: null };
  const note = 'same bytes as ' + src.displayNo + ' (' + src.originalName + '); nothing new was stored';
  if (kind !== 'bank_csv' || accounts === null || books.extractions(src.displayNo).length > 0) {
    return { ...base, proposals: null, notes: [note], statement: null };
  }
  // Stored before but never read into proposals (for example taken in without accounts): read it now.
  const read = books.batch(() => extract(books, src, options, accounts));
  return { ...base, proposals: read.proposals, notes: [note, ...read.notes], statement: read.statement };
}

interface Read { readonly proposals: { first: number; last: number } | null; readonly notes: string[]; readonly statement: BankStatement | null }

function extract(books: Books, src: SourceDoc, options: IntakeOptions, accounts: Accounts | null): Read {
  let st: BankStatement;
  try {
    const bytes = readFileSync(resolveStoredPath(books.dir, src.storedPath));
    st = parseBankCsv(bytes, { ...(options.profile === undefined ? {} : { profile: options.profile }), ...(options.dateOrder === undefined ? {} : { dateOrder: options.dateOrder }) });
  } catch (err) {
    if (!(err instanceof SaError)) throw err;
    return { proposals: null, statement: null, notes: ['stored, but not read as a bank or card CSV: ' + err.message] };
  }
  const notes = [...st.assumptions];
  if (st.errorCount > 0) {
    notes.push(String(st.errorCount) + ' row(s) could not be read, so no entries were proposed from this file: ' + st.errors.slice(0, 5).map((e) => 'line ' + String(e.line) + ': ' + e.message).join('; '));
    return { proposals: null, statement: st, notes };
  }
  if (st.rows.length === 0) return { proposals: null, statement: st, notes: [...notes, 'no transaction rows found'] };
  if (accounts === null) {
    return { proposals: null, statement: st, notes: [...notes, String(st.rows.length) + ' rows read; run intake again with --bank-account and --offset-account to propose entries'] };
  }
  const ids = st.rows.map((r) => books.propose({
    date: r.date,
    memo: r.description === '' ? '(no description)' : r.description,
    lines: [
      { account: accounts.bank, amountCents: r.amountCents },
      { account: accounts.offset, amountCents: -r.amountCents, memo: 'uncategorised; re-code before approving' },
    ],
    cites: [{ source: src.displayNo, line: r.line, ...(r.quote === null ? {} : { quote: r.quote }) }],
  }, options.by).id);
  const proposals = { first: ids[0] ?? 0, last: ids[ids.length - 1] ?? 0 };
  books.recordExtraction({ source: src.displayNo, extractor: EXTRACTOR_ID, profile: st.profile, rowCount: st.rows.length, proposals, checks: extractionReport(st) }, options.by);
  return { proposals, statement: st, notes };
}

/** What the journal keeps about one extraction: the layout, the guesses and the checks. */
export function extractionReport(st: BankStatement): Json {
  return JSON.parse(JSON.stringify({
    profile: st.profile, encoding: st.encoding, headerLine: st.headerLine, dateOrder: st.dateOrder, dateOrderAssumed: st.dateOrderAssumed,
    assumptions: st.assumptions, skipped: st.skipped, skippedCount: st.skippedCount, ...st.checks,
  })) as Json;
}

interface Accounts { readonly bank: string; readonly offset: string }

function checkAccounts(books: Books, o: IntakeOptions): Accounts | null {
  if (o.bankAccount === undefined && o.offsetAccount === undefined) return null;
  if (o.bankAccount === undefined || o.offsetAccount === undefined) fail('INVALID_INPUT', 'give both --bank-account and --offset-account, or neither');
  const all = books.accounts();
  const bank = all.find((a) => a.number === o.bankAccount);
  const offset = all.find((a) => a.number === o.offsetAccount);
  if (!bank) fail('NOT_FOUND', 'no account ' + o.bankAccount);
  if (!offset) fail('NOT_FOUND', 'no account ' + o.offsetAccount);
  if (bank.class !== 'A' && bank.class !== 'L') fail('INVALID_INPUT', 'the bank account must be an asset (bank) or a liability (credit card), not class ' + bank.class);
  if (bank.number === offset.number) fail('INVALID_INPUT', 'the bank account and the offset account must differ');
  return { bank: bank.number, offset: offset.number };
}
