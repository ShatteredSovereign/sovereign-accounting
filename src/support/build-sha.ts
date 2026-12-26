/** Short build SHA discovery from local git metadata only (no subprocess, no network). */
import { isAbsolute, join, resolve } from 'node:path';
import { isDirectory, readSmallFile } from './safe-files.ts';

const MAX_GIT_FILE_BYTES = 64 * 1024;
const SHORT_SHA_LENGTH = 12;
const SHA_PATTERN = /^[0-9a-f]{7,64}$/i;
const REF_PATTERN = /^refs\/[A-Za-z0-9._/-]{1,200}$/;

function gitDirOf(root: string): string | null {
  const dotGit = join(root, '.git');
  if (isDirectory(dotGit)) return dotGit;
  const pointer = readSmallFile(dotGit, MAX_GIT_FILE_BYTES);
  if (pointer === null) return null;
  const m = /^gitdir: *(.{1,1024})$/.exec(pointer.trim());
  if (m?.[1] === undefined) return null;
  const target = m[1].trim();
  return isAbsolute(target) ? target : resolve(root, target);
}

function packedRefSha(gitDir: string, ref: string): string | null {
  const packed = readSmallFile(join(gitDir, 'packed-refs'), MAX_GIT_FILE_BYTES) ?? '';
  for (const line of packed.split('\n')) {
    const [sha, name] = line.trim().split(' ');
    if (name === ref && sha !== undefined && SHA_PATTERN.test(sha)) return sha;
  }
  return null;
}

function shaFromRef(gitDir: string, ref: string): string | null {
  if (!REF_PATTERN.test(ref) || ref.includes('..')) return null;
  const loose = readSmallFile(join(gitDir, ref), MAX_GIT_FILE_BYTES)?.trim();
  if (loose !== undefined && SHA_PATTERN.test(loose)) return loose;
  return packedRefSha(gitDir, ref);
}

function shaFromGit(root: string | null): string | undefined {
  if (root === null) return undefined;
  const gitDir = gitDirOf(root);
  if (gitDir === null) return undefined;
  const head = readSmallFile(join(gitDir, 'HEAD'), MAX_GIT_FILE_BYTES)?.trim() ?? '';
  if (SHA_PATTERN.test(head)) return head;
  if (!head.startsWith('ref: ')) return undefined;
  return shaFromRef(gitDir, head.slice(5).trim()) ?? undefined;
}

function validSha(value: string | undefined): string | null {
  return typeof value === 'string' && SHA_PATTERN.test(value.trim()) ? value.trim().toLowerCase().slice(0, SHORT_SHA_LENGTH) : null;
}

/** Explicit build SHA, else the checkout HEAD, else `"unknown"`. */
export function resolveBuildSha(explicit: string | undefined, root: string | null): string {
  const candidates = [explicit, shaFromGit(root)];
  for (const c of candidates) {
    const sha = validSha(c);
    if (sha !== null) return sha;
  }
  return 'unknown';
}
