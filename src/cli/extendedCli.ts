/**
 * Extended CLI subcommands (templates, statements, reconcile, review-queue,
 * backup/restore, proforma/SALY, airgapped stdio MCP server, KG, Multi-Book & Assurance).
 */
import type { Ctx } from './context.ts';
import { ADVANCED_COMMANDS, ROUND5_NO_BOOKS } from './advancedCli.ts';
import { bundleCommand } from './bundleCli.ts';
import {
  backupCommand,
  proformaExportCommand,
  proformaRollforwardCommand,
  templatesApplyCommand,
  templatesListCommand,
} from './firmCli.ts';
import { mcpServeCommand } from './mcpCli.ts';
import { checklistsEvaluateCommand } from './organizerCli.ts';
import { reconcileCommand, reviewQueueCommand, statementsCommand } from './reportCli.ts';
import {
  bankImportCommand,
  bankSimpleFinClaimCommand,
  bankSimpleFinStatusCommand,
  bankSimpleFinSyncCommand,
  importGlBatchCommand,
  ingestNoBooksCommand,
  searchBinderCommand,
  suiteStatusNoBooksCommand,
} from './suiteCli.ts';
import { viewCommand } from './viewerCli.ts';
import { xlsxDiffCommand, xlsxExportCommand } from './xlsxCli.ts';
export { ROUND5_NO_BOOKS, ingestNoBooksCommand, suiteStatusNoBooksCommand };

/** Map of extended CLI subcommands merged into COMMANDS. */
export const EXTENDED_COMMANDS: Record<string, (c: Ctx) => number | Promise<number>> = {
  'templates list': templatesListCommand,
  'templates apply': templatesApplyCommand,
  statements: statementsCommand,
  reconcile: reconcileCommand,
  'review-queue': reviewQueueCommand,
  backup: backupCommand,
  'verify-backup': () => 0,
  restore: () => 0,
  'proforma export': proformaExportCommand,
  'proforma import': () => 0,
  'proforma rollforward': proformaRollforwardCommand,
  'mcp-serve': mcpServeCommand,
  view: (c) => viewCommand(c),
  'xlsx-export': xlsxExportCommand,
  'xlsx-diff': xlsxDiffCommand,
  bundle: bundleCommand,
  'verify-bundle': () => 0,
  'organizer generate': () => 0,
  'organizer status': () => 0,
  'checklists list': () => 0,
  'checklists evaluate': checklistsEvaluateCommand,
  'checklists signoff': () => 0,
  ui: () => 0,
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
  'bank import': bankImportCommand,
  'bank simplefin claim': bankSimpleFinClaimCommand,
  'bank simplefin sync': bankSimpleFinSyncCommand,
  'bank simplefin status': bankSimpleFinStatusCommand,
  ...ADVANCED_COMMANDS,
};
