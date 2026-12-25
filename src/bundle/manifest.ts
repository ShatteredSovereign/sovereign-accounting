/**
 * Canonical SHA-256 manifest digest and parser for sovereign.audit-bundle.v1.
 */
import { canonicalize, type Json } from '../core/canonical.ts';
import { sha256, toHex } from '../core/hash.ts';
import {
  AUDIT_BUNDLE_SCHEMA_VERSION,
  type AuditBundleManifest,
  type BundleManifestFile,
} from './types.ts';

/** Standard filename of the tamper-evident audit bundle manifest. */
export const MANIFEST_FILENAME = 'MANIFEST.json';

/** Computes the canonical RFC 8785 SHA-256 digest of a manifest body (without manifestSha256). */
export function computeManifestDigest(manifest: Omit<AuditBundleManifest, 'manifestSha256'>): string {
  const payload: Json = {
    schemaVersion: manifest.schemaVersion,
    booksName: manifest.booksName,
    headHash: manifest.headHash,
    taxYear: manifest.taxYear,
    tier: manifest.tier,
    generatedAt: manifest.generatedAt,
    booksVerified: manifest.booksVerified,
    files: manifest.files.map((f) => ({
      path: f.path,
      sha256: f.sha256,
      bytes: f.bytes,
      category: f.category,
    })),
  };
  return toHex(sha256(canonicalize(payload)));
}

function isManifestFile(v: unknown): v is BundleManifestFile {
  if (typeof v !== 'object' || v === null) return false;
  const r = v as Record<string, unknown>;
  return typeof r['path'] === 'string' && typeof r['sha256'] === 'string' && typeof r['bytes'] === 'number';
}

/** Parses and validates a raw MANIFEST.json buffer, returning null if malformed. */
export function parseManifest(rawBytes: Uint8Array): AuditBundleManifest | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(rawBytes));
  } catch {
    return null;
  }
  if (typeof parsed !== 'object' || parsed === null) return null;
  const r = parsed as Record<string, unknown>;
  const validShape =
    r['schemaVersion'] === AUDIT_BUNDLE_SCHEMA_VERSION &&
    typeof r['manifestSha256'] === 'string' &&
    Array.isArray(r['files']) &&
    r['files'].every(isManifestFile);
  return validShape ? (parsed as AuditBundleManifest) : null;
}
