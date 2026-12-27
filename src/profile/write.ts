/**
 * Atomic safe writer for sovereign.entity-profile.v1.
 * Parent must already be a real directory. Symlinks and file-as-parent are refused.
 */
import { randomBytes } from 'node:crypto';
import {
  closeSync,
  existsSync,
  fsyncSync,
  lstatSync,
  openSync,
  renameSync,
  unlinkSync,
  writeSync,
} from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fail, SaError } from '../core/errors.ts';
import { cloneJson } from './types.ts';
import { parseEntityProfile } from './validate.ts';
import { ENTITY_PROFILE_SCHEMA, type EntityProfile } from './types.ts';

const WRITE_PREFIX = 'Could not write entity-profile: ';

function wrapWriteError(err: unknown): never {
  const detail = err instanceof Error ? err.message : String(err);
  fail('IO', `${WRITE_PREFIX}${detail}`);
}

function assertSafeParent(filePath: string): string {
  const abs = resolve(filePath);
  const parent = dirname(abs);
  try {
    if (!existsSync(parent)) fail('IO', `${WRITE_PREFIX}parent directory does not exist`);
    const st = lstatSync(parent);
    if (st.isSymbolicLink() || !st.isDirectory()) {
      fail('NOT_ALLOWED', `${WRITE_PREFIX}parent must be a real directory`);
    }
  } catch (err) {
    if (err instanceof SaError) throw err;
    wrapWriteError(err);
  }
  return abs;
}

function assertSafeTarget(abs: string): void {
  if (!existsSync(abs)) return;
  const st = lstatSync(abs);
  if (st.isSymbolicLink() || !st.isFile()) {
    fail('NOT_ALLOWED', `${WRITE_PREFIX}refusing unsafe target`);
  }
}

/** Serializes a profile for disk, preserving unknown keys already on the object. */
export function serializeEntityProfile(profile: EntityProfile): Record<string, unknown> {
  const parsed = parseEntityProfile(profile);
  const out = cloneJson(parsed) as Record<string, unknown>;
  out['schemaVersion'] = ENTITY_PROFILE_SCHEMA;
  return out;
}

function writeTempThenRename(abs: string, content: string): void {
  const tmpPath = `${abs}.${randomBytes(6).toString('hex')}.tmp`;
  const fd = openSync(tmpPath, 'wx', 0o600);
  try {
    writeSync(fd, content, undefined, 'utf8');
    fsyncSync(fd);
  } catch (err) {
    closeSync(fd);
    try { unlinkSync(tmpPath); } catch { /* intentional-fallback: temp cleanup is best-effort */ }
    wrapWriteError(err);
  }
  closeSync(fd);
  renameSync(tmpPath, abs);
}

/** Writes a validated entity profile atomically. */
export function writeEntityProfile(filePath: string, profile: EntityProfile): string {
  const abs = assertSafeParent(filePath);
  try {
    assertSafeTarget(abs);
    const body = `${JSON.stringify(serializeEntityProfile(profile), null, 2)}\n`;
    writeTempThenRename(abs, body);
    return abs;
  } catch (err) {
    if (err instanceof SaError) throw err;
    wrapWriteError(err);
  }
}
