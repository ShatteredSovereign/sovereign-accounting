/**
 * Symlink-safe, containment-checked, atomic filesystem helpers for audit bundles
 * (FM-006, FM-008, FM-011, FM-031).
 */
import { randomUUID } from 'node:crypto';
import {
  chmodSync,
  closeSync,
  constants,
  fstatSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeSync,
} from 'node:fs';
import { dirname, posix, relative, resolve, sep } from 'node:path';
import { fail } from '../core/errors.ts';

const NOFOLLOW_FLAG =
  typeof (constants as { O_NOFOLLOW?: number }).O_NOFOLLOW === 'number'
    ? (constants as { O_NOFOLLOW: number }).O_NOFOLLOW
    : 0;
const READ_ONLY_MODE = 0o444;
const TEMP_FILE_MODE = 0o600;

/** Ensures a directory exists and is not a symbolic link, returning its realpath. */
export function ensureSafeBundleRoot(dirPath: string): string {
  const abs = resolve(dirPath);
  try {
    const st = lstatSync(abs);
    if (st.isSymbolicLink() || !st.isDirectory()) {
      fail('NOT_ALLOWED', `bundle root must be a real directory (not a symlink): "${abs}"`);
    }
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
    mkdirSync(abs, { recursive: true });
  }
  return realpathSync(abs);
}

/** Verifies an existing bundle directory is a real directory and returns its realpath. */
export function assertExistingBundleRoot(dirPath: string): string {
  const abs = resolve(dirPath);
  const st = lstatSync(abs);
  if (st.isSymbolicLink() || !st.isDirectory()) {
    fail('NOT_ALLOWED', `bundle root is not a real directory: "${abs}"`);
  }
  return realpathSync(abs);
}

function assertSafeRelPosix(relPosix: string): string {
  const invalid = relPosix === '' || relPosix.startsWith('/') || relPosix.includes('\\') || relPosix.includes('\0');
  if (invalid) fail('NOT_ALLOWED', `unsafe bundle relative path: "${relPosix}"`);
  const normalized = posix.normalize(relPosix);
  const escapes = normalized === '.' || normalized === '..' || normalized.startsWith('../');
  if (escapes) fail('NOT_ALLOWED', `bundle path escapes root: "${relPosix}"`);
  return normalized;
}

/** Resolves a relative POSIX path inside realRoot and enforces trailing-separator containment (FM-008). */
export function resolveContainedPath(realRoot: string, relPosix: string): string {
  const normalized = assertSafeRelPosix(relPosix);
  const target = resolve(realRoot, normalized);
  const prefix = realRoot.endsWith(sep) ? realRoot : realRoot + sep;
  if (!target.startsWith(prefix)) {
    fail('NOT_ALLOWED', `bundle path escapes root containment: "${relPosix}"`);
  }
  return target;
}

function rejectSymlinkPath(filePath: string): void {
  try {
    if (lstatSync(filePath).isSymbolicLink()) {
      fail('NOT_ALLOWED', `refusing to overwrite symbolic link: "${filePath}"`);
    }
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw err;
  }
}

/** Writes bytes atomically via temp-file + fsync + rename inside realRoot (FM-006). */
export function writeBundleFileAtomic(
  realRoot: string,
  relPosix: string,
  bytes: Uint8Array,
  readOnly = false,
): string {
  const target = resolveContainedPath(realRoot, relPosix);
  mkdirSync(dirname(target), { recursive: true });
  rejectSymlinkPath(target);
  const tmp = `${target}.${String(process.pid)}.${randomUUID()}.tmp`;
  try {
    const fd = openSync(tmp, 'wx', TEMP_FILE_MODE);
    try {
      writeSync(fd, bytes);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    renameSync(tmp, target);
    if (readOnly) chmodSync(target, READ_ONLY_MODE);
    return target;
  } catch (err) {
    try {
      rmSync(tmp, { force: true });
    } catch {
      // intentional-fallback: best-effort cleanup of temp file before rethrowing primary write error
    }
    throw err;
  }
}

/** Reads a regular file via O_NOFOLLOW + lstat + fstat without following symlinks (FM-011, FM-031). */
export function readFileNoSymlink(filePath: string): Uint8Array {
  const st = lstatSync(filePath);
  if (st.isSymbolicLink() || !st.isFile()) {
    fail('NOT_ALLOWED', `refusing to read symlink or non-regular file: "${filePath}"`);
  }
  const fd = openSync(filePath, constants.O_RDONLY | NOFOLLOW_FLAG);
  try {
    if (!fstatSync(fd).isFile()) {
      fail('NOT_ALLOWED', `path is not a regular file: "${filePath}"`);
    }
    return new Uint8Array(readFileSync(fd));
  } finally {
    closeSync(fd);
  }
}

/** Recursively walks a bundle directory, recording regular files and reporting any symlinks found. */
export function walkBundleDirectory(
  realRoot: string,
  currentDir: string,
  files: string[],
  symlinks: string[],
): void {
  const entries = readdirSync(currentDir).sort();
  for (const name of entries) {
    const full = resolve(currentDir, name);
    const st = lstatSync(full);
    const rel = relative(realRoot, full).split(sep).join('/');
    if (st.isSymbolicLink()) {
      symlinks.push(rel);
    } else if (st.isDirectory()) {
      walkBundleDirectory(realRoot, full, files, symlinks);
    } else if (st.isFile()) {
      files.push(rel);
    }
  }
}
