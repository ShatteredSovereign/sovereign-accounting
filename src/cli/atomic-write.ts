/**
 * Atomic, symlink-safe file writer for CLI outputs (FM-006, FM-011, FM-031).
 */
import { randomUUID } from 'node:crypto';
import { closeSync, fsyncSync, lstatSync, openSync, renameSync, rmSync, writeSync } from 'node:fs';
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
