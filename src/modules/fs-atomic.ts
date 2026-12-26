/**
 * Atomic JSON persistence (FM-006), bounded TOCTOU-safe reads (FM-011),
 * and symlink-safe path containment (FM-008, FM-031).
 */
import { randomBytes } from 'node:crypto';
import {
  closeSync,
  constants,
  existsSync,
  fstatSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readSync,
  realpathSync,
  renameSync,
  unlinkSync,
  writeSync,
} from 'node:fs';
import { dirname, resolve, sep } from 'node:path';
import { fail } from '../core/errors.ts';

const MAX_JSON_FILE_BYTES = 16 * 1_048_576;

/** Ensures a directory exists and is not a symlink (FM-031). */
export function ensureSafeDir(dirPath: string): string {
  const abs = resolve(dirPath);
  if (existsSync(abs)) {
    const st = lstatSync(abs);
    if (st.isSymbolicLink() || !st.isDirectory()) {
      fail('NOT_ALLOWED', `Path must be a real directory, not a symlink: ${abs}`);
    }
    return realpathSync(abs);
  }
  mkdirSync(abs, { recursive: true });
  return realpathSync(abs);
}

/** Verifies that candidatePath resolves inside rootDir (FM-008). */
export function assertInsideRoot(rootDir: string, candidatePath: string): string {
  const realRoot = realpathSync(rootDir);
  const absCandidate = resolve(realRoot, candidatePath);
  const prefix = realRoot.endsWith(sep) ? realRoot : `${realRoot}${sep}`;
  if (absCandidate !== realRoot && !absCandidate.startsWith(prefix)) {
    fail('NOT_ALLOWED', `Path escapes root directory: ${candidatePath}`);
  }
  return absCandidate;
}

/** Writes UTF-8 content atomically using temp file + fsync + rename (FM-006). */
export function writeTextAtomic(filePath: string, content: string): void {
  const dir = dirname(filePath);
  ensureSafeDir(dir);
  const tmpPath = `${filePath}.${randomBytes(6).toString('hex')}.tmp`;
  const fd = openSync(tmpPath, 'wx', 0o600);
  try {
    writeSync(fd, content, undefined, 'utf8');
    fsyncSync(fd);
  } catch (err) {
    closeSync(fd);
    unlinkSync(tmpPath);
    throw err;
  }
  closeSync(fd);
  renameSync(tmpPath, filePath);
}

/** Writes formatted JSON atomically (FM-006). */
export function writeJsonAtomic(filePath: string, data: unknown): void {
  writeTextAtomic(filePath, `${JSON.stringify(data, null, 2)}\n`);
}

function readAllFromFd(fd: number, size: number): Buffer {
  const buf = Buffer.alloc(size);
  let offset = 0;
  while (offset < size) {
    const n = readSync(fd, buf, offset, size - offset, offset);
    if (n <= 0) break;
    offset += n;
  }
  return buf.subarray(0, offset);
}

/** Reads a regular non-symlink UTF-8 file up to maxBytes using a single fd (FM-011, FM-031). */
export function readBoundedUtf8(filePath: string, maxBytes: number): string {
  if (lstatSync(filePath).isSymbolicLink()) {
    fail('NOT_ALLOWED', `Refusing to read symlink: ${filePath}`);
  }
  const flags = constants.O_RDONLY | (constants.O_NOFOLLOW || 0);
  const fd = openSync(filePath, flags);
  try {
    const st = fstatSync(fd);
    if (!st.isFile()) fail('NOT_ALLOWED', `Refusing to read non-regular file: ${filePath}`);
    if (st.size > maxBytes) fail('NOT_ALLOWED', `File exceeds size limit (${maxBytes} bytes): ${filePath}`);
    return readAllFromFd(fd, st.size).toString('utf8');
  } finally {
    closeSync(fd);
  }
}

/** Reads and parses a bounded JSON file if present, returning null only when missing. */
export function readJsonFileOrNull(filePath: string): unknown {
  if (!existsSync(filePath)) return null;
  return JSON.parse(readBoundedUtf8(filePath, MAX_JSON_FILE_BYTES)) as unknown;
}
