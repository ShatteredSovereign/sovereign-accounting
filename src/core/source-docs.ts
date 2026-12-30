/**
 * Source documents on disk: content-addressed, read-only copies under `<books folder>/sources/`.
 *
 * The original file is never moved or changed. Its bytes are copied to
 * `sources/<first two hex chars>/<sha256><.ext>`, the copy is re-hashed to prove it is identical,
 * and it is marked read-only. The database keeps only the hash and the relative path, so a books
 * folder can be moved or zipped as a whole. `verify` re-hashes every stored copy.
 */
import { chmodSync, constants, copyFileSync, existsSync, fstatSync, lstatSync, mkdirSync, openSync, readSync, closeSync, readFileSync, readdirSync, renameSync, unlinkSync } from 'node:fs';
import { basename, dirname, extname, isAbsolute, relative, resolve, sep } from 'node:path';
import { fail } from './errors.ts';
import { hashFile, toHex } from './hash.ts';

export const TEXT_MEDIA_TYPES: ReadonlySet<string> = new Set(['text/csv', 'text/plain']);

/** Metadata for a content-addressed read-only source file stored under sources/. */
export interface StoredFile {
  readonly sha256: Buffer;
  readonly bytes: number;
  readonly storedPath: string;
  readonly mediaType: string;
  readonly originalName: string;
}

const NOFOLLOW_FLAG = (constants as { O_NOFOLLOW?: number }).O_NOFOLLOW ?? 0;
const READ_OPEN_FLAGS = constants.O_RDONLY | NOFOLLOW_FLAG;

function assertRegularSourceFile(filePath: string): void {
  let st: ReturnType<typeof lstatSync>;
  try {
    st = lstatSync(filePath);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') fail('NOT_FOUND', `no file at ${filePath}`);
    throw err;
  }
  if (st.isSymbolicLink()) fail('NOT_ALLOWED', `refusing to follow symbolic link: ${filePath}`);
  if (!st.isFile()) fail('NOT_ALLOWED', `source path is not a regular file: ${filePath}`);
}

/** Copy a file into the store. Returns where it went; does not touch the database. */
export function storeSourceFile(booksDir: string, filePath: string, mediaTypeOverride?: string): StoredFile {
  assertRegularSourceFile(filePath);
  const original = hashFile(filePath);
  const hex = toHex(original.sha256);
  const ext = safeExtension(filePath);
  const storedPath = `sources/${hex.slice(0, 2)}/${hex}${ext}`;
  const target = resolveStoredPath(booksDir, storedPath);
  if (!existsSync(target) || !hashFile(target).sha256.equals(original.sha256)) {
    mkdirSync(dirname(target), { recursive: true });
    // Copy to a temporary name and rename, so a crash never leaves a half-written file under the
    // final name.
    const tmp = `${target}.partial-${process.pid}`;
    copyFileSync(filePath, tmp);
    if (!hashFile(tmp).sha256.equals(original.sha256)) {
      unlinkSync(tmp);
      fail('IO', `the copy of ${filePath} did not match the original; the file may be changing`);
    }
    if (existsSync(target)) chmodSync(target, 0o644);
    renameSync(tmp, target);
  }
  chmodSync(target, 0o444);
  return {
    sha256: original.sha256,
    bytes: original.bytes,
    storedPath,
    mediaType: mediaTypeOverride ?? detectMediaType(filePath),
    originalName: safeOriginalName(filePath),
  };
}

/** Resolve a stored path and refuse anything that would land outside the books folder. */
export function resolveStoredPath(booksDir: string, storedPath: string): string {
  if (isAbsolute(storedPath) || storedPath.includes('..') || storedPath.includes('\\') || !storedPath.startsWith('sources/')) {
    fail('NOT_ALLOWED', `unsafe stored path: ${storedPath}`);
  }
  const root = resolve(booksDir);
  const full = resolve(root, ...storedPath.split('/'));
  const rel = relative(root, full);
  if (rel.startsWith('..') || isAbsolute(rel) || !rel.startsWith(`sources${sep}`)) fail('NOT_ALLOWED', `unsafe stored path: ${storedPath}`);
  return full;
}

/** Reads a stored text source document from the books sources directory. */
export function readSourceText(booksDir: string, storedPath: string): string {
  return readFileSync(resolveStoredPath(booksDir, storedPath), 'utf8');
}

/** Checks whether a stored source file still exists and matches its recorded SHA-256 hash. */
export function sourceFileStatus(booksDir: string, storedPath: string, expected: Buffer): 'ok' | 'missing' | 'changed' {
  const full = resolveStoredPath(booksDir, storedPath);
  if (!existsSync(full)) return 'missing';
  return hashFile(full).sha256.equals(expected) ? 'ok' : 'changed';
}

/**
 * Files under sources/ that the books do not know about, as stored paths. A stray file is harmless
 * to the numbers, but it means someone wrote into the evidence folder, so verify reports it.
 */
export function unreferencedSourceFiles(booksDir: string, known: ReadonlySet<string>): string[] {
  const root = resolve(booksDir, 'sources');
  const found: string[] = [];
  const walk = (dir: string, prefix: string): void => {
    for (const name of readdirSync(dir)) {
      const stored = `${prefix}/${name}`;
      if (lstatSync(resolve(dir, name)).isDirectory()) walk(resolve(dir, name), stored);
      else if (!known.has(stored)) found.push(stored);
    }
  };
  if (existsSync(root) && lstatSync(root).isDirectory()) walk(root, 'sources');
  return found.sort();
}

function safeExtension(filePath: string): string {
  const ext = extname(filePath).toLowerCase();
  return /^\.[a-z0-9]{1,8}$/.test(ext) ? ext : '';
}

/** Sanitizes an original file name by removing path separators, control chars, and bidi overrides. */
export function safeOriginalName(filePath: string): string {
  // Keep only the file name, and replace anything that could confuse a terminal or a path.
  // eslint-disable-next-line no-control-regex -- matching control characters is the point
  const name = basename(filePath).normalize('NFC').replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069/\\]/gu, '_');
  return name.slice(0, 255) || 'unnamed';
}

const MAGIC: readonly { bytes: number[]; type: string }[] = [
  { bytes: [0x25, 0x50, 0x44, 0x46, 0x2d], type: 'application/pdf' },
  { bytes: [0x89, 0x50, 0x4e, 0x47], type: 'image/png' },
  { bytes: [0xff, 0xd8, 0xff], type: 'image/jpeg' },
  { bytes: [0x50, 0x4b, 0x03, 0x04], type: 'application/zip' },
  { bytes: [0x47, 0x49, 0x46, 0x38], type: 'image/gif' },
  { bytes: [0x49, 0x49, 0x2a, 0x00], type: 'image/tiff' },
  { bytes: [0x4d, 0x4d, 0x00, 0x2a], type: 'image/tiff' },
];

/** Formats whose signature is not at offset 0: WEBP ("RIFF....WEBP") and HEIC/HEIF ("....ftypheic"). */
function detectContainer(head: Buffer, n: number): string | null {
  if (n >= 12 && head.toString('latin1', 0, 4) === 'RIFF' && head.toString('latin1', 8, 12) === 'WEBP') return 'image/webp';
  const brand = n >= 12 && head.toString('latin1', 4, 8) === 'ftyp' ? head.toString('latin1', 8, 12) : '';
  if (['heic', 'heix', 'hevc', 'heim', 'heis', 'mif1', 'msf1'].includes(brand)) return 'image/heic';
  return null;
}

const BY_EXTENSION: ReadonlyMap<string, string> = new Map([
  ['.csv', 'text/csv'],
  ['.txt', 'text/plain'],
  ['.md', 'text/plain'],
]);

/** Sniffs the media type of a file from its leading magic bytes and extension. */
export function detectMediaType(filePath: string): string {
  assertRegularSourceFile(filePath);
  const head = Buffer.alloc(12);
  const fd = openSync(filePath, READ_OPEN_FLAGS);
  let n: number;
  try {
    if (!fstatSync(fd).isFile()) fail('NOT_ALLOWED', `source path is not a regular file: ${filePath}`);
    n = readSync(fd, head, 0, 12, 0);
  } finally {
    closeSync(fd);
  }
  for (const m of MAGIC) {
    if (n >= m.bytes.length && m.bytes.every((b, i) => head[i] === b)) return m.type;
  }
  return detectContainer(head, n) ?? BY_EXTENSION.get(extname(filePath).toLowerCase()) ?? 'application/octet-stream';
}

