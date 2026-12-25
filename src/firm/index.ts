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
export {
  PROFORMA_SCHEMA_VERSION,
  buildProformaPackage,
  rollforwardSaly,
  verifyProformaIntegrity,
  type CarryforwardScheduleItem,
  type CurrentYearRollforwardInput,
  type LeadSheetTemplate,
  type PayerShell,
  type ProformaAccountRecord,
  type ProformaInput,
  type ProformaPackage,
  type RecurringAjeTemplate,
  type RolledForwardAccountRow,
  type SalyRollforwardReport,
  type SerializedProformaAccount,
} from './proforma.ts';
export { importProformaCsv } from './proforma-import.ts';
