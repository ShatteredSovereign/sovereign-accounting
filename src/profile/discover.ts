/**
 * Discover a sibling or workspace sovereign.entity-profile.v1 file for tax-handoff export.
 * Explicit --entity-profile wins; otherwise the books directory is searched before its parent.
 */
import { existsSync, lstatSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { readEntityProfileFile } from './io.ts';
import { ENTITY_PROFILE_FILE, type EntityProfile } from './types.ts';

const PROFILE_SUFFIX = '-entity-profile.json';

function isReadableProfileFile(path: string): boolean {
  if (!existsSync(path)) return false;
  const st = lstatSync(path);
  return st.isFile() && !st.isSymbolicLink();
}

function profileNamesIn(dir: string): readonly string[] {
  if (!existsSync(dir) || !lstatSync(dir).isDirectory()) return [];
  const names = readdirSync(dir);
  const exact = names.includes(ENTITY_PROFILE_FILE) ? [ENTITY_PROFILE_FILE] : [];
  const suffixed = names
    .filter((name) => name.endsWith(PROFILE_SUFFIX) && name !== ENTITY_PROFILE_FILE)
    .sort();
  return [...exact, ...suffixed];
}

function firstProfileInDir(dir: string): EntityProfile | null {
  for (const name of profileNamesIn(dir)) {
    const path = join(dir, name);
    if (!isReadableProfileFile(path)) continue;
    return readEntityProfileFile(path);
  }
  return null;
}

function searchDirs(booksDir: string): readonly string[] {
  const books = resolve(booksDir);
  const parent = dirname(books);
  return parent === books ? [books] : [books, parent];
}

/**
 * Load an explicit entity-profile path, or discover `entity-profile.json` /
 * `*-entity-profile.json` beside the books or in the parent workspace directory.
 * Returns null when no candidate file is present.
 */
export function discoverEntityProfile(booksDir: string, explicitPath?: string): EntityProfile | null {
  if (explicitPath !== undefined && explicitPath.trim() !== '') {
    return readEntityProfileFile(explicitPath);
  }
  for (const dir of searchDirs(booksDir)) {
    const found = firstProfileInDir(dir);
    if (found !== null) return found;
  }
  return null;
}
