/** Bounded, symlink-rejecting reads of local metadata files (never throws, never reports paths). */
import { lstatSync, readFileSync, statSync } from 'node:fs';

/** Reads a small regular file; returns null for missing, symlinked, non-file or oversized paths. */
export function readSmallFile(path: string, maxBytes: number): string | null {
  try {
    const st = lstatSync(path);
    if (!st.isFile() || st.size > maxBytes) return null;
    return readFileSync(path, 'utf8');
  } catch {
    // intentional-fallback: absent or unreadable metadata degrades to "unknown", never to an error leak.
    return null;
  }
}

/** True when the path resolves to a directory. */
export function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    // intentional-fallback: a missing path is simply not a directory.
    return false;
  }
}
