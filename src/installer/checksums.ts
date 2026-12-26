/**
 * Fail-closed SHA256SUMS.txt generator and verifier for staged desktop installer artifacts.
 * Enforces realpath containment (FM-008), cross-platform symlink rejection (FM-031),
 * bounded file reads (FM-029), and deterministic sorting (FM-025).
 */
import { createHash } from 'node:crypto';
import { closeSync, constants as fsConstants, fstatSync, lstatSync, openSync, readFileSync, realpathSync } from 'node:fs';
import { isAbsolute, resolve, sep } from 'node:path';
import { fail } from '../core/errors.ts';
import type { ChecksumFailure, ChecksumVerificationResult, InstallerArtifactEntry } from './types.ts';

const MAX_ARTIFACT_BYTES = 256 * 1024 * 1024;
const SHA256_LINE = /^([0-9a-f]{64}) {2}(.+)$/;
const NO_FOLLOW_FLAG: number = (fsConstants as { readonly O_NOFOLLOW?: number }).O_NOFOLLOW ?? 0;
const READ_FLAGS = fsConstants.O_RDONLY | NO_FOLLOW_FLAG;

function hasForbiddenPathChars(relPath: string): boolean {
  return /[\0\r\n]/.test(relPath) || isAbsolute(relPath) || relPath.startsWith('/') || relPath.startsWith('\\');
}

function isUnsafeRelativePath(relPath: string): boolean {
  if (relPath.trim() === '' || relPath !== relPath.trim()) return true;
  if (hasForbiddenPathChars(relPath)) return true;
  return relPath.replace(/\\/g, '/').split('/').some((seg) => seg === '..' || seg === '');
}

function readSafeArtifactBytes(rootReal: string, relPath: string): { readonly bytes: Buffer; readonly size: number } {
  const candidate = resolve(rootReal, relPath);
  const prefix = rootReal.endsWith(sep) ? rootReal : `${rootReal}${sep}`;
  if (!candidate.startsWith(prefix)) {
    fail('NOT_ALLOWED', `Artifact path escapes release root: ${relPath}`);
  }
  const lst = lstatSync(candidate);
  if (lst.isSymbolicLink()) fail('NOT_ALLOWED', `Refusing symlinked release artifact: ${relPath}`);
  const realCandidate = realpathSync(candidate);
  if (!realCandidate.startsWith(prefix)) {
    fail('NOT_ALLOWED', `Resolved artifact escapes release root: ${relPath}`);
  }
  const fd = openSync(realCandidate, READ_FLAGS);
  try {
    const st = fstatSync(fd);
    if (!st.isFile()) fail('NOT_ALLOWED', `Artifact is not a regular file: ${relPath}`);
    if (st.size > MAX_ARTIFACT_BYTES) fail('INVALID_INPUT', `Artifact exceeds size cap: ${relPath}`);
    return { bytes: readFileSync(fd), size: st.size };
  } finally {
    closeSync(fd);
  }
}

/** Computes a symlink-safe, root-contained SHA-256 entry for a single staged artifact. */
export function computeFileSha256Safe(rootDir: string, relativePath: string): InstallerArtifactEntry {
  const posixPath = relativePath.replace(/\\/g, '/');
  if (isUnsafeRelativePath(posixPath)) fail('NOT_ALLOWED', `Unsafe relative artifact path: ${relativePath}`);
  const rootReal = realpathSync(resolve(rootDir));
  const { bytes, size } = readSafeArtifactBytes(rootReal, posixPath);
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  return { relativePath: posixPath, sha256, bytes: size };
}

/** Generates deterministic SHA256SUMS.txt text and artifact entries for a list of relative paths. */
export function createReleaseChecksums(
  rootDir: string,
  relativePaths: readonly string[],
): { readonly checksumsText: string; readonly artifacts: readonly InstallerArtifactEntry[] } {
  const sorted = [...new Set(relativePaths.map((p) => p.replace(/\\/g, '/')))].sort();
  const artifacts = sorted.map((rel) => computeFileSha256Safe(rootDir, rel));
  const checksumsText = artifacts.map((a) => `${a.sha256}  ${a.relativePath}`).join('\n') + (artifacts.length > 0 ? '\n' : '');
  return { checksumsText, artifacts };
}

function classifyVerifyError(relPath: string, err: unknown): ChecksumFailure {
  const msg = err instanceof Error ? err.message : String(err);
  if (msg.includes('symlink')) return { relativePath: relPath, reason: 'SYMLINK_REJECTED', detail: msg };
  if (msg.includes('ENOENT')) return { relativePath: relPath, reason: 'MISSING_FILE', detail: msg };
  if (msg.includes('escapes release root')) return { relativePath: relPath, reason: 'UNSAFE_PATH', detail: msg };
  return { relativePath: relPath, reason: 'UNREADABLE_FILE', detail: msg };
}

function verifySingleLine(
  rootReal: string,
  line: string,
  seen: Set<string>,
): { readonly ok: true } | { readonly ok: false; readonly failure: ChecksumFailure } {
  const match = SHA256_LINE.exec(line);
  if (match === null) {
    return { ok: false, failure: { relativePath: line, reason: 'MALFORMED_LINE', detail: 'Line does not match "<sha256>  <path>" format' } };
  }
  const expectedDigest = match[1] ?? '';
  const relPath = match[2] ?? '';
  if (isUnsafeRelativePath(relPath)) {
    return { ok: false, failure: { relativePath: relPath, reason: 'UNSAFE_PATH', detail: 'Path contains traversal or absolute segments' } };
  }
  if (seen.has(relPath)) {
    return { ok: false, failure: { relativePath: relPath, reason: 'DUPLICATE_PATH', detail: 'Duplicate entry in SHA256SUMS.txt' } };
  }
  seen.add(relPath);
  try {
    const actual = computeFileSha256Safe(rootReal, relPath);
    if (actual.sha256 !== expectedDigest) {
      return { ok: false, failure: { relativePath: relPath, reason: 'DIGEST_MISMATCH', detail: `Expected ${expectedDigest}, got ${actual.sha256}` } };
    }
    return { ok: true };
  } catch (err) {
    return { ok: false, failure: classifyVerifyError(relPath, err) };
  }
}

/** Verifies every entry in a SHA256SUMS.txt manifest fail-closed against files inside rootDir. */
export function verifyReleaseChecksums(rootDir: string, checksumsText: string): ChecksumVerificationResult {
  const rootReal = realpathSync(resolve(rootDir));
  const lines = checksumsText
    .replace(/\r\n/g, '\n')
    .split('\n')
    .filter((line) => line.trim() !== '');
  if (lines.length === 0) {
    return {
      ok: false,
      verifiedCount: 0,
      failures: [{ relativePath: 'SHA256SUMS.txt', reason: 'MALFORMED_LINE', detail: 'Checksum manifest is empty' }],
    };
  }
  const seen = new Set<string>();
  const failures: ChecksumFailure[] = [];
  let verifiedCount = 0;
  for (const line of lines) {
    const outcome = verifySingleLine(rootReal, line, seen);
    if (outcome.ok) verifiedCount += 1;
    else failures.push(outcome.failure);
  }
  return { ok: failures.length === 0, verifiedCount, failures };
}
