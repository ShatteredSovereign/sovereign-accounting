/**
 * Atomic, symlink-safe file writer for CLI outputs (FM-006, FM-011, FM-031).
 */
import { randomUUID } from 'node:crypto';
import { closeSync, constants, fstatSync, fsyncSync, lstatSync, openSync, readFileSync, renameSync, rmSync, writeSync } from 'node:fs';
import { UsageError } from './context.ts';

function rejectSymlinkTarget(outPath: string): void {
  try {
    if (lstatSync(outPath).isSymbolicLink()) {
      throw new UsageError(`refusing to overwrite symbolic link: ${outPath}`);
    }
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw err;
  }
}

/** Writes UTF-8 text atomically via temp-file + fsync + rename, refusing symlink targets. */
export function writeTextAtomic(outPath: string, content: string): void {
  rejectSymlinkTarget(outPath);
  const tmpPath = `${outPath}.${String(process.pid)}.${randomUUID()}.tmp`;
  try {
    const fd = openSync(tmpPath, 'wx', 0o600);
    try {
      writeSync(fd, content, null, 'utf8');
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    renameSync(tmpPath, outPath);
  } catch (err) {
    try {
      rmSync(tmpPath, { force: true });
    } catch {
      // intentional-fallback: best-effort cleanup of temp file before rethrowing primary write error
    }
    throw err;
  }
}

/** Writes binary bytes atomically via temp-file + fsync + rename, refusing symlink targets. */
export function writeBytesAtomic(outPath: string, bytes: Uint8Array): void {
  rejectSymlinkTarget(outPath);
  const tmpPath = `${outPath}.${String(process.pid)}.${randomUUID()}.tmp`;
  try {
    const fd = openSync(tmpPath, 'wx', 0o600);
    try {
      writeSync(fd, bytes);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    renameSync(tmpPath, outPath);
  } catch (err) {
    try {
      rmSync(tmpPath, { force: true });
    } catch {
      // intentional-fallback: best-effort cleanup of temp file before rethrowing primary write error
    }
    throw err;
  }
}

const NOFOLLOW_FLAG = typeof (constants as { O_NOFOLLOW?: number }).O_NOFOLLOW === 'number'
  ? (constants as { O_NOFOLLOW: number }).O_NOFOLLOW
  : 0;

/** Reads a regular file safely without following symlinks (FM-011, FM-031). */
export function readBytesNoSymlink(filePath: string): Uint8Array {
  const st = lstatSync(filePath);
  if (st.isSymbolicLink() || !st.isFile()) {
    throw new UsageError(`refusing to read symlink or non-regular file: ${filePath}`);
  }
  const fd = openSync(filePath, constants.O_RDONLY | NOFOLLOW_FLAG);
  try {
    if (!fstatSync(fd).isFile()) {
      throw new UsageError(`not a regular file: ${filePath}`);
    }
    return new Uint8Array(readFileSync(fd));
  } finally {
    closeSync(fd);
  }
}
