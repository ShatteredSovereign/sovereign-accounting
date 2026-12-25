/**
 * Fail-closed verifier for P4 Accountant Audit Bundles (sovereign.audit-bundle.v1).
 */
import { existsSync } from 'node:fs';
import { sha256, toHex } from '../core/hash.ts';
import {
  assertExistingBundleRoot,
  readFileNoSymlink,
  resolveContainedPath,
  walkBundleDirectory,
} from './fs-safe.ts';
import { computeManifestDigest, MANIFEST_FILENAME, parseManifest } from './manifest.ts';
import type { AuditBundleManifest, VerifyAuditBundleResult } from './types.ts';

function checkUnexpectedFiles(
  diskFiles: readonly string[],
  manifest: AuditBundleManifest,
  problems: string[],
): void {
  const expected = new Set(manifest.files.map((f) => f.path));
  for (const rel of diskFiles) {
    if (rel !== MANIFEST_FILENAME && !expected.has(rel)) {
      problems.push(`unexpected extra file in bundle: ${rel}`);
    }
  }
}

function verifyManifestFiles(
  realRoot: string,
  manifest: AuditBundleManifest,
  problems: string[],
): number {
  let verified = 0;
  for (const entry of manifest.files) {
    const target = resolveContainedPath(realRoot, entry.path);
    if (!existsSync(target)) {
      problems.push(`missing bundle file: ${entry.path}`);
      continue;
    }
    const bytes = readFileNoSymlink(target);
    const hashMismatch = bytes.byteLength !== entry.bytes || toHex(sha256(bytes)) !== entry.sha256;
    if (hashMismatch) {
      problems.push(`tampered bundle file: ${entry.path}`);
      continue;
    }
    verified += 1;
  }
  return verified;
}

function loadAndCheckManifest(realRoot: string, problems: string[]): AuditBundleManifest | null {
  const manifestPath = resolveContainedPath(realRoot, MANIFEST_FILENAME);
  if (!existsSync(manifestPath)) {
    problems.push('missing MANIFEST.json');
    return null;
  }
  const manifest = parseManifest(readFileNoSymlink(manifestPath));
  if (manifest === null) {
    problems.push('invalid or unsupported MANIFEST.json');
    return null;
  }
  const { manifestSha256, ...body } = manifest;
  if (computeManifestDigest(body) !== manifestSha256) {
    problems.push('MANIFEST.json self-hash mismatch');
  }
  return manifest;
}

/**
 * Verifies every file in an accountant audit bundle against MANIFEST.json.
 * Rejects missing, extra, tampered, or symlinked files (FM-008, FM-011, FM-031).
 */
export function verifyAuditBundle(bundleDir: string): VerifyAuditBundleResult {
  let realRoot: string;
  try {
    realRoot = assertExistingBundleRoot(bundleDir);
  } catch (err) {
    return { ok: false, manifest: null, verifiedFiles: 0, problems: [(err as Error).message] };
  }
  const diskFiles: string[] = [];
  const symlinks: string[] = [];
  walkBundleDirectory(realRoot, realRoot, diskFiles, symlinks);
  const problems = symlinks.map((s) => `symlink refused in bundle: ${s}`);
  const manifest = loadAndCheckManifest(realRoot, problems);
  if (manifest === null) return { ok: false, manifest: null, verifiedFiles: 0, problems };
  checkUnexpectedFiles(diskFiles, manifest, problems);
  const verifiedFiles = verifyManifestFiles(realRoot, manifest, problems);
  return { ok: problems.length === 0, manifest, verifiedFiles, problems };
}
