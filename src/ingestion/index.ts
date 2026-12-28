/**
 * User-Chosen Storage, Read-Only Workpaper Mounts & 20-Year Streaming Whole-Folder Ingestion barrel.
 */
export { extractZipLeavesSafely, storeBufferBlob, storeFileBlobStreaming, streamFileSha256, type ExtractedZipLeaf, type StoredBlobResult } from './blobs.ts';
export { assertValidLimits, classifyDocCategory, extractClientSlug, extractEntityType, extractTaxYear, extractTaxYearFromText, isGenericIngestFolder, resolveDocumentTaxYear, shouldSkipIngestionPath, sortNewestYearsFirst } from './classify.ts';
export { readIngestedIndex, readLastIngestionSummary, runWholeFolderIngestion, type RunIngestionOptions } from './engine.ts';
export { addWorkpaperMount, loadStorageConfig, removeWorkpaperMount, resolveUserDataDir } from './storage.ts';
export {
  DEFAULT_INGESTION_LIMITS,
  type IngestedDocRecord,
  type IngestionCheckpoint,
  type IngestionError,
  type IngestionLimits,
  type IngestionSummary,
  type StorageConfig,
  type WorkpaperMount,
} from './types.ts';
