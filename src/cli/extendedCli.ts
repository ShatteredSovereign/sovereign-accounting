/**
 * Extended CLI subcommands (templates, statements, reconcile, review-queue,
 * backup/restore, proforma/SALY, airgapped stdio MCP server, KG, Multi-Book & Assurance).
 */
import { resolve } from 'node:path';
import { Books } from '../core/books.ts';
import { need, print } from './context.ts';
import type { Ctx } from './context.ts';
import { ADVANCED_COMMANDS, ROUND5_NO_BOOKS } from './advancedCli.ts';
import {
  backupCommand,
  proformaExportCommand,
  proformaRollforwardCommand,
  templatesApplyCommand,
  templatesListCommand,
} from './firmCli.ts';
import { mcpServeCommand } from './mcpCli.ts';
import { checklistsEvaluateCommand } from './organizerCli.ts';
import { importGlBatchCommand, ingestNoBooksCommand, searchBinderCommand, suiteStatusNoBooksCommand } from './suiteCli.ts';
export { ROUND5_NO_BOOKS, ingestNoBooksCommand, suiteStatusNoBooksCommand };
export { CLOSE_HELP, CLOSE_OPTIONS } from './advancedCli.ts';

/** `sa migrate-schema --backup-dir <dir>`: explicit backup-and-migrate step for deferred schema migrations. */
function migrateSchemaCommand(c: Ctx): number {
  const dir = resolve(need(c, 'backup-dir', '<backup-dir>'));
  const booksPath = resolve(c.opts.books);
  c.books.close();
  const report = Books.migrateSchemaWithBackup(booksPath, dir);
  return print(
    c,
    report,
    () => `${report.migrated ? 'Applied' : 'No pending'} deferred schema migrations for ${report.books} (migrations ${report.appliedBefore.join(',')} -> ${report.appliedAfter.join(',')})\nBackup: ${report.backups.map((b) => b.backup).join(', ')}`,
  );
}

/** Map of extended CLI subcommands merged into COMMANDS. */
export const EXTENDED_COMMANDS: Record<string, (c: Ctx) => number | Promise<number>> = {
  'templates list': templatesListCommand,
  'templates apply': templatesApplyCommand,
  statements: async (c) => (await import('./reportCli.ts')).statementsCommand(c),
  reconcile: async (c) => (await import('./reportCli.ts')).reconcileCommand(c),
  'review-queue': async (c) => (await import('./reportCli.ts')).reviewQueueCommand(c),
  'forensic scan': async (c) => (await import('./reportCli.ts')).forensicScanCommand(c),
  'forensic draft': async (c) => (await import('./reportCli.ts')).forensicDraftCommand(c),
  backup: backupCommand,
  'migrate-schema': migrateSchemaCommand,
  'verify-backup': () => 0,
  restore: () => 0,
  'proforma export': proformaExportCommand,
  'proforma import': () => 0,
  'proforma rollforward': proformaRollforwardCommand,
  'mcp-serve': mcpServeCommand,
  view: async (c) => (await import('./viewerCli.ts')).viewCommand(c),
  'xlsx-export': async (c) => (await import('./xlsxCli.ts')).xlsxExportCommand(c),
  'xlsx-diff': async (c) => (await import('./xlsxCli.ts')).xlsxDiffCommand(c),
  bundle: async (c) => (await import('./bundleCli.ts')).bundleCommand(c),
  'verify-bundle': () => 0,
  'organizer generate': () => 0,
  'organizer status': () => 0,
  'checklists list': () => 0,
  'checklists evaluate': checklistsEvaluateCommand,
  'checklists signoff': () => 0,
  ui: () => 0,
  license: () => 0,
  'entity-profile': () => 0,
  ingest: () => 0,
  'suite-status': () => 0,
  search: searchBinderCommand,
  'import-gl-batch': importGlBatchCommand,
  'sign keygen': () => 0,
  'sign rotate': () => 0,
  'sign record': () => 0,
  'sign verify': () => 0,
  'onboarding status': () => 0,
  'onboarding init': () => 0,
  'onboarding map-archive': () => 0,
  'onboarding consent': () => 0,
  'onboarding check-ai-access': () => 0,
  'help-wiki list': () => 0,
  'help-wiki read': () => 0,
  'help-wiki search': () => 0,
  ...ADVANCED_COMMANDS,
};
