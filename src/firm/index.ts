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
export {
  ORGANIZER_SCHEMA_VERSION,
  generateClientOrganizer,
  summarizeOrganizerStatus,
  updateOrganizerDocumentStatus,
  verifyOrganizerIntegrity,
  type ClientOrganizerPacket,
  type OrganizerAnswer,
  type OrganizerDocStatus,
  type OrganizerDocumentItem,
  type OrganizerQuestion,
  type OrganizerStatusSummary,
} from './organizer.ts';
export { renderOrganizerHtml, renderOrganizerMarkdown } from './organizer-render.ts';
export {
  CHECKLIST_CATALOG,
  CHECKLIST_ENTITY_TYPES,
  type ChecklistCategory,
  type ChecklistEntityType,
  type ChecklistTemplateItem,
  type ChecklistTriggerRule,
} from './checklist-catalog.ts';
export {
  CHECKLIST_BINDER_SCHEMA_VERSION,
  evaluateEntityChecklist,
  getChecklistTemplate,
  listChecklistEntityTypes,
  recordChecklistSignoff,
  toTaxHandoffChecklistSummary,
  verifyChecklistBinderIntegrity,
  type ChecklistBinder,
  type ChecklistSignoffAnswer,
  type EvaluatedChecklistItem,
} from './checklists.ts';
