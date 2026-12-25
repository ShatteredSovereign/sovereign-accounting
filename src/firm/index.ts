/** Public API for multi-client firm portfolio discovery, workpapers, and verified portable backups. */
export {
  checkWorkpapersReadyForSignoff,
  discoverPracticePortfolio,
  type EngagementSummary,
  type ProvenancePointer,
  type ReviewNote,
  type WorkpaperRecord,
  type WorkpaperTickmark,
} from './portfolio.ts';
export {
  BACKUP_MANIFEST_VERSION,
  createPortableBackup,
  restorePortableBackup,
  verifyPortableBackup,
  type BackupFileEntry,
  type BackupManifest,
  type BackupVerifyResult,
} from './backup.ts';
