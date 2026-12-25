/**
 * Public types for the P4 Accountant Audit Bundle (sovereign.audit-bundle.v1).
 */
import type { WorkspaceTier } from '../templates/coa-templates.ts';

/** Versioned schema identifier for audit bundle manifests. */
export const AUDIT_BUNDLE_SCHEMA_VERSION = 'sovereign.audit-bundle.v1' as const;

/** Logical category of each artifact inside an accountant audit bundle. */
export type BundleFileCategory =
  | 'readme'
  | 'viewer'
  | 'export'
  | 'xlsx'
  | 'tax-handoff'
  | 'proforma'
  | 'signoffs'
  | 'source';

/** One SHA-256 verified file entry in MANIFEST.json. */
export interface BundleManifestFile {
  readonly path: string;
  readonly sha256: string;
  readonly bytes: number;
  readonly category: BundleFileCategory;
}

/** Tamper-evident manifest written atomically to MANIFEST.json (FM-006, FM-025). */
export interface AuditBundleManifest {
  readonly schemaVersion: typeof AUDIT_BUNDLE_SCHEMA_VERSION;
  readonly booksName: string;
  readonly headHash: string;
  readonly taxYear: number;
  readonly tier: WorkspaceTier;
  readonly generatedAt: string;
  readonly booksVerified: true;
  readonly files: readonly BundleManifestFile[];
  readonly manifestSha256: string;
}

/** Options controlling createAuditBundle generation. */
export interface CreateAuditBundleOptions {
  readonly asOf?: string;
  readonly taxYear?: number;
  readonly tier?: WorkspaceTier;
  readonly generatedAt?: string;
}

/** Fail-closed verification result returned by verifyAuditBundle. */
export interface VerifyAuditBundleResult {
  readonly ok: boolean;
  readonly manifest: AuditBundleManifest | null;
  readonly verifiedFiles: number;
  readonly problems: readonly string[];
}
