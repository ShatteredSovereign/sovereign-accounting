/**
 * Extended CLI subcommands (templates, statements, reconcile, review-queue,
 * backup/restore, proforma/SALY, and airgapped stdio MCP server).
 */
import type { Ctx } from './context.ts';
import {
  backupCommand,
  proformaExportCommand,
  proformaRollforwardCommand,
  templatesApplyCommand,
  templatesListCommand,
} from './firmCli.ts';
import { mcpServeCommand } from './mcpCli.ts';
import { reconcileCommand, reviewQueueCommand, statementsCommand } from './reportCli.ts';
import { viewCommand } from './viewerCli.ts';
import { bundleCommand } from './bundleCli.ts';
import { checklistsEvaluateCommand } from './organizerCli.ts';
import { kgNeighborsCommand, kgPromoteCommand, kgRebuildCommand, kgSearchCommand, kgVerifyCommand } from './kgCli.ts';
import { ingestNoBooksCommand, searchBinderCommand, suiteStatusNoBooksCommand } from './suiteCli.ts';
export { ingestNoBooksCommand, suiteStatusNoBooksCommand };
import { xlsxDiffCommand, xlsxExportCommand } from './xlsxCli.ts';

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
  'kg-search': kgSearchCommand,
  'kg-neighbors': kgNeighborsCommand,
  'kg-verify': kgVerifyCommand,
  'kg-rebuild': kgRebuildCommand,
  'kg-promote': kgPromoteCommand,
};
