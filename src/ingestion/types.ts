/**
 * User-Chosen Storage, Read-Only Workpaper Mounts & 20-Year Streaming Whole-Folder Ingestion types.
 */

/** Read-only in-place workpaper folder mounted alongside the user's Data Folder. */
export interface WorkpaperMount {
  readonly id: string;
  readonly label: string;
  readonly rootPath: string;
  readonly readOnly: true;
  readonly addedAt: string;
}

/** Persisted storage configuration keeping user data outside the app install directory. */
export interface StorageConfig {
  readonly schemaVersion: '1.0.0';
  readonly dataDir: string;
  readonly workpaperMounts: readonly WorkpaperMount[];
  readonly updatedAt: string;
}

/** Fail-closed numeric limits enforced during whole-folder ingestion (FM-009, FM-029). */
export interface IngestionLimits {
  readonly maxFiles: number;
  readonly maxFileBytes: number;
  readonly maxZipDepth: number;
  readonly maxZipEntries: number;
  readonly maxZipEntryBytes: number;
  readonly maxZipTotalBytes: number;
  readonly maxCompressionRatio: number;
}

const BYTES_PER_MIB = 1_048_576;

/** Default safe limits for multi-decade legacy folder ingestion. */
export const DEFAULT_INGESTION_LIMITS: IngestionLimits = {
  maxFiles: 50_000,
  maxFileBytes: 512 * BYTES_PER_MIB,
  maxZipDepth: 3,
  maxZipEntries: 2_048,
  maxZipEntryBytes: 25 * BYTES_PER_MIB,
  maxZipTotalBytes: 256 * BYTES_PER_MIB,
  maxCompressionRatio: 100,
};

/** Resumable per-file checkpoint state persisted atomically across runs. */
export interface IngestionCheckpoint {
  readonly schemaVersion: '1.0.0';
  readonly runId: string;
  readonly sourceRoot: string;
  readonly completedKeys: Readonly<Record<string, string>>;
  readonly updatedAt: string;
}

/** One indexed document rebuilt from a legacy client folder or nested archive. */
export interface IngestedDocRecord {
  readonly contentHash: string;
  readonly logicalPath: string;
  readonly clientSlug: string;
  readonly taxYear: number | null;
  readonly entityType: string | null;
  readonly docCategory: string;
  readonly sizeBytes: number;
  readonly fromArchive: string | null;
  readonly storedBlobPath: string;
  readonly ingestedAt: string;
}

/** Non-fatal per-file error captured during ingestion (never silently swallowed, FM-001/FM-005). */
export interface IngestionError {
  readonly path: string;
  readonly code: string;
  readonly message: string;
}

/** Summary returned by runWholeFolderIngestion(). */
export interface IngestionSummary {
  readonly runId: string;
  readonly sourceRoot: string;
  readonly totalDiscovered: number;
  readonly newlyIngested: number;
  readonly skippedCheckpoint: number;
  readonly skippedMedia: number;
  readonly deduplicatedBlobs: number;
  readonly archivesExtracted: number;
  readonly errors: readonly IngestionError[];
  readonly yearsFound: readonly number[];
  readonly clientsFound: readonly string[];
  readonly truncated: boolean;
}
