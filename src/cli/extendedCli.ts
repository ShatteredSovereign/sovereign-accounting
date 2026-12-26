/**
 * Extended CLI subcommands (templates, statements, reconcile, review-queue,
 * backup/restore, proforma/SALY, airgapped stdio MCP server, KG, Multi-Book & Assurance).
 */
import type { Ctx } from './context.ts';
import { ADVANCED_COMMANDS } from './advancedCli.ts';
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
import { importGlBatchCommand, ingestNoBooksCommand, searchBinderCommand, suiteStatusNoBooksCommand } from './suiteCli.ts';
import { viewCommand } from './viewerCli.ts';
import { xlsxDiffCommand, xlsxExportCommand } from './xlsxCli.ts';
export { ingestNoBooksCommand, suiteStatusNoBooksCommand };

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
  ...ADVANCED_COMMANDS,
};
