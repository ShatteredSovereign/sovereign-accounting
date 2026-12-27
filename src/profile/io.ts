/** Locate, load, and save entity-profile.json with symlink-safe reads. */
import { existsSync, lstatSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fail } from '../core/errors.ts';
import { readBoundedUtf8 } from '../modules/fs-atomic.ts';
import { parseEntityProfile, parseEntityProfileText } from './validate.ts';
import { writeEntityProfile } from './write.ts';
import { ENTITY_PROFILE_FILE, MAX_ENTITY_PROFILE_BYTES, type EntityProfile } from './types.ts';

function readProfileText(path: string): string {
  const st = lstatSync(path);
  if (st.isSymbolicLink()) fail('NOT_ALLOWED', `Refusing to read symlink: ${path}`);
  if (!st.isFile()) fail('IO', `Path is not a regular file: ${path}`);
  if (st.size > MAX_ENTITY_PROFILE_BYTES) {
    fail('INVALID_INPUT', `entity-profile exceeds ${String(MAX_ENTITY_PROFILE_BYTES)} bytes.`);
  }
  return readBoundedUtf8(path, MAX_ENTITY_PROFILE_BYTES);
}

/** Reads and validates an entity-profile.json file. */
export function readEntityProfileFile(filePath: string): EntityProfile {
  const abs = resolve(filePath);
  if (!existsSync(abs)) fail('NOT_FOUND', 'entity-profile was not found.');
  return parseEntityProfileText(readProfileText(abs));
}

/** Loads entity-profile.json from a directory, or null when absent. */
export function loadEntityProfileIfPresent(dir: string): EntityProfile | null {
  const path = join(resolve(dir), ENTITY_PROFILE_FILE);
  if (!existsSync(path)) return null;
  return readEntityProfileFile(path);
}

/** Validates and atomically writes a profile to the given path. */
export function saveEntityProfile(filePath: string, raw: unknown): EntityProfile {
  const profile = parseEntityProfile(raw);
  writeEntityProfile(filePath, profile);
  return profile;
}
