/**
 * Grouped advanced CLI subcommands (Knowledge Graph + Multi-Book + Assurance)
 * to keep extendedCli.ts module fan-out within the strict <= 10 coupling budget.
 */
import type { Ctx } from './context.ts';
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
};
