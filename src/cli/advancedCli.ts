/**
 * Grouped advanced CLI subcommands (Knowledge Graph + Multi-Book + Assurance + Schedules + Costing)
 * to keep extendedCli.ts module fan-out within the strict <= 10 coupling budget.
 */
import { signKeygenNoBooks, signRecordNoBooks, signRotateNoBooks, signVerifyNoBooks } from './signingCli.ts';
import {
  helpWikiListNoBooks,
  helpWikiReadNoBooks,
  helpWikiSearchNoBooks,
  onboardingCheckAiAccessNoBooks,
  onboardingConsentNoBooks,
  onboardingInitNoBooks,
  onboardingMapArchiveNoBooks,
  onboardingStatusNoBooks,
} from './onboardingHelpCli.ts';
import type { Io } from './context.ts';
import type { Ctx } from './context.ts';
import { closeExceptionsCommand, closeYearCommand, importAjeV1Command } from './closeCli.ts';
export { CLOSE_HELP, CLOSE_OPTIONS } from './closeCli.ts';
import {
  kgNeighborsCommand,
  kgPromoteCommand,
  kgRebuildCommand,
  kgSearchCommand,
  kgVerifyCommand,
} from './kgCli.ts';
import {
  assuranceInitCommand,
  covenantSimCommand,
  lensCompareCommand,
  sumReportCommand,
} from './multibookCli.ts';
import {
  migrateImportCommand,
  migratePreviewCommand,
  payrollAddWorkerCommand,
  payrollListWorkersCommand,
  payrollPostCommand,
  payrollRunCommand,
  payrollStubCommand,
  payrollWorksheetCommand,
} from './payrollMigrationsCli.ts';
import {
  clientAddCommand,
  clientConsolidatedCommand,
  clientHouseholdCommand,
  clientLinkCommand,
  clientListCommand,
  snapshotCreateCommand,
  snapshotListCommand,
  snapshotRestoreCommand,
  snapshotVerifyCommand,
  workpaperDeleteCommand,
  workpaperHistoryCommand,
  workpaperPutCommand,
  workpaperRestoreCommand,
} from './storageGraphCli.ts';
import {
  costingSummaryCommand,
  importTimeBillingCommand,
  scheduleLoanCommand,
  scheduleMerchantCommand,
  scheduleReCommand,
  scheduleScorpCommand,
} from './schedulesCostingCli.ts';

type AdvancedCliHandler = (c: Ctx) => number | Promise<number>;

/** Advanced CLI command map merged into EXTENDED_COMMANDS. */
export const ADVANCED_COMMANDS: Record<string, AdvancedCliHandler> = {
  'kg-search': kgSearchCommand,
  'kg-neighbors': kgNeighborsCommand,
  'kg-verify': kgVerifyCommand,
  'kg-rebuild': kgRebuildCommand,
  'kg-promote': kgPromoteCommand,
  'lens-compare': lensCompareCommand,
  'covenant-sim': covenantSimCommand,
  'assurance-init': assuranceInitCommand,
  'sum-report': sumReportCommand,
  'schedule-re': scheduleReCommand,
  'schedule-merchant': scheduleMerchantCommand,
  'schedule-loan': scheduleLoanCommand,
  'schedule-scorp': scheduleScorpCommand,
  'costing-summary': costingSummaryCommand,
  'import-time-billing': importTimeBillingCommand,
  'payroll add-worker': payrollAddWorkerCommand,
  'payroll list-workers': payrollListWorkersCommand,
  'payroll run': payrollRunCommand,
  'payroll post': payrollPostCommand,
  'payroll stub': payrollStubCommand,
  'payroll worksheet': payrollWorksheetCommand,
  'migrate preview': migratePreviewCommand,
  'migrate import': migrateImportCommand,
  'snapshot create': snapshotCreateCommand,
  'snapshot list': snapshotListCommand,
  'snapshot verify': snapshotVerifyCommand,
  'snapshot restore': snapshotRestoreCommand,
  'workpaper put': workpaperPutCommand,
  'workpaper history': workpaperHistoryCommand,
  'workpaper delete': workpaperDeleteCommand,
  'workpaper restore': workpaperRestoreCommand,
  'close-year': closeYearCommand,
  'close-exceptions': closeExceptionsCommand,
  'import-aje-v1': importAjeV1Command,
  'client add': clientAddCommand,
  'client list': clientListCommand,
  'client link': clientLinkCommand,
  'client household': clientHouseholdCommand,
  'client consolidated': clientConsolidatedCommand,
};

/** Round 5 no-books CLI command entries. */
export const ROUND5_NO_BOOKS: readonly (readonly [string, (args: readonly string[], opts: Ctx['opts'], io: Io) => number | Promise<number>])[] = [
  ['sign keygen', signKeygenNoBooks],
  ['sign rotate', signRotateNoBooks],
  ['sign record', signRecordNoBooks],
  ['sign verify', signVerifyNoBooks],
  ['onboarding status', onboardingStatusNoBooks],
  ['onboarding init', onboardingInitNoBooks],
  ['onboarding map-archive', onboardingMapArchiveNoBooks],
  ['onboarding consent', onboardingConsentNoBooks],
  ['onboarding check-ai-access', onboardingCheckAiAccessNoBooks],
  ['help-wiki list', helpWikiListNoBooks],
  ['help-wiki read', helpWikiReadNoBooks],
  ['help-wiki search', helpWikiSearchNoBooks],
];
