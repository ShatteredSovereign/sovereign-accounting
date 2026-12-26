/**
 * Hardened local filesystem helpers for atomic writes, symlink-proof reads,
 * and realpath containment (FM-006, FM-008, FM-010, FM-031).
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
  readFileSync,
  realpathSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { fail } from '../core/errors.ts';

/** Returns true when value contains any ASCII control character (0x00-0x1f or 0x7f). */
export function hasControlChars(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

/** Writes bytes or UTF-8 text atomically via temp file + fsync + rename (FM-006). */
export function writeAtomicFile(targetPath: string, data: Buffer | string): void {
  const dir = dirname(targetPath);
  mkdirSync(dir, { recursive: true });
  if (existsSync(targetPath) && lstatSync(targetPath).isSymbolicLink()) {
    fail('NOT_ALLOWED', `refusing to overwrite symlink: "${targetPath}"`);
  }
  const tmpPath = join(dir, `.${basename(targetPath)}.${randomBytes(6).toString('hex')}.tmp`);
  try {
    const fd = openSync(tmpPath, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, 0o600);
    try {
      writeFileSync(fd, data);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    renameSync(tmpPath, targetPath);
  } catch (err) {
    try { unlinkSync(tmpPath); } catch { /* intentional-fallback: best-effort cleanup of temp file */ }
    throw err;
  }
}

/** Reads a regular file safely while rejecting symlinks cross-platform (FM-031). */
export function readRegularFileSync(filePath: string): Buffer {
  const st = lstatSync(filePath);
  if (st.isSymbolicLink() || !st.isFile()) {
    fail('NOT_ALLOWED', `refusing symlink or non-regular file: "${filePath}"`);
  }
  const noFollow = typeof constants.O_NOFOLLOW === 'number' ? constants.O_NOFOLLOW : 0;
  const fd = openSync(filePath, constants.O_RDONLY | noFollow);
  try {
    const fst = fstatSync(fd);
    if (!fst.isFile()) fail('NOT_ALLOWED', `non-regular file descriptor: "${filePath}"`);
    return readFileSync(fd);
  } finally {
    closeSync(fd);
  }
}

/** Asserts that candidatePath resolves strictly inside rootDir (FM-008). */
export function assertWithinDir(rootDir: string, candidatePath: string): string {
  const realRoot = realpathSync(rootDir);
  const resolvedRoot = resolve(rootDir);
  const resolved = resolve(candidatePath);
  const prefix = realRoot.endsWith(sep) ? realRoot : `${realRoot}${sep}`;
  if (existsSync(resolved)) {
    const st = lstatSync(resolved);
    if (st.isSymbolicLink()) fail('NOT_ALLOWED', `symlink not permitted: "${candidatePath}"`);
    const realCandidate = realpathSync(resolved);
    if (realCandidate !== realRoot && !realCandidate.startsWith(prefix)) {
      fail('NOT_ALLOWED', `path escapes root directory: "${candidatePath}"`);
    }
    return realCandidate;
  }
  const rel = relative(resolvedRoot, resolved);
  if (rel.startsWith('..') || rel === '') {
    fail('NOT_ALLOWED', `path escapes root directory: "${candidatePath}"`);
  }
  const mapped = resolve(realRoot, rel);
  if (!mapped.startsWith(prefix)) {
    fail('NOT_ALLOWED', `path escapes root directory: "${candidatePath}"`);
  }
  return mapped;
}

/** Formats a file path as a single-quoted SQLite string literal after rejecting control chars. */
export function escapeSqlPathLiteral(filePath: string): string {
  if (hasControlChars(filePath)) {
    fail('INVALID_INPUT', 'snapshot path contains control characters');
  }
  return `'${filePath.replace(/'/g, "''")}'`;
}
