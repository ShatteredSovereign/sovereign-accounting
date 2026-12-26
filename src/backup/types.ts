/**
 * Types for Backup-Compatible Local Storage & Atomic SQLite Snapshots
 * (zero DPAPI/hardware lock-in, zero OS registry state, FM-006/FM-008/FM-025/FM-031).
 */

/** Schema version for the deterministic SHA-256 snapshot manifest. */
export const SNAPSHOT_MANIFEST_VERSION = 'sovereign.snapshot-manifest.v1' as const;

/** Trigger reason recorded for an atomic snapshot. */
export type SnapshotTrigger = 'manual' | 'nightly' | 'app-close';

/** Metadata for one verified single-file atomic snapshot. */
export interface SnapshotRecord {
  readonly id: string;
  readonly fileName: string;
  readonly relativePath: string;
  readonly createdAt: string;
  readonly bytes: number;
  readonly sha256: string;
  readonly booksName: string;
  readonly booksHeadSeq: number;
  readonly booksHeadHash: string;
  readonly trigger: SnapshotTrigger;
}

/** Deterministic manifest stored at <dataDir>/snapshots/manifest.json. */
export interface SnapshotManifest {
  readonly schemaVersion: typeof SNAPSHOT_MANIFEST_VERSION;
  readonly updatedAt: string;
  readonly retentionLimit: number;
  readonly snapshots: readonly SnapshotRecord[];
  readonly manifestSha256: string;
}

/** Input options for creating an atomic self-contained SQLite snapshot. */
export interface CreateSnapshotOptions {
  readonly dataDir: string;
  readonly booksPath: string;
  readonly trigger?: SnapshotTrigger;
  readonly retentionLimit?: number;
  readonly now?: string;
}

/** Result returned by verifySnapshot(). */
export interface SnapshotVerifyResult {
  readonly ok: boolean;
  readonly snapshotId: string;
  readonly filePath: string | null;
  readonly expectedSha256: string | null;
  readonly actualSha256: string | null;
  readonly ledgerValid: boolean;
  readonly booksHeadSeq: number | null;
  readonly booksHeadHash: string | null;
  readonly problems: readonly string[];
}

/** Input options for drop-in hardware recovery via restoreSnapshot(). */
export interface RestoreSnapshotOptions {
  readonly dataDir: string;
  readonly snapshotId: string;
  readonly targetDir: string;
  readonly overwrite?: boolean;
}

/** Result returned by restoreSnapshot(). */
export interface RestoreSnapshotResult {
  readonly restoredBooksPath: string;
  readonly snapshotId: string;
  readonly sha256: string;
  readonly booksHeadSeq: number;
  readonly booksHeadHash: string;
  readonly verified: true;
}

/** Plain user-chosen data directory layout summary. */
export interface DataLayoutSummary {
  readonly dataDir: string;
  readonly snapshotsDir: string;
  readonly clientsDir: string;
  readonly manifestPath: string;
  readonly snapshotCount: number;
  readonly latestSnapshot: SnapshotRecord | null;
  readonly zeroDpapi: true;
  readonly zeroRegistryState: true;
}
