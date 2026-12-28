/**
 * `sa close-year`, `sa close-exceptions`, and `sa import-aje-v1`.
 * Year-end close never runs on a calendar tick; a human names the through-date.
 */
import { fail } from '../core/errors.ts';
import { json, need, opt, print, UsageError, type Ctx } from './context.ts';

/** CLI flags used by year-end close, date guardrails and tax-handoff lock. */
export const CLOSE_OPTIONS = {
  're-account': { type: 'string' },
  'confirm-backdate': { type: 'boolean', default: false },
  'strict-dates': { type: 'boolean', default: false },
  lock: { type: 'boolean', default: false },
} as const;

/** Help lines for the close commands, interpolated into `sa --help`. */
export const CLOSE_HELP = `  close-year --through YYYY-MM-DD --as <human> --reason "..."
                                         one-click year-end close for any fiscal date; never auto-runs on Jan 1
  close-exceptions                       CPA prior-period and close exception report
  import-aje-v1 <file> --as <handle> --source S-0001
                                         import sovereign.accounting.aje.v1 packets from workpapers`;

interface CloseYearArgs {
  readonly through: string;
  readonly by: string;
  readonly reason: string;
  readonly reAccount: string | undefined;
  readonly source: string | undefined;
}

function throughDate(c: Ctx): string {
  const through = opt(c, 'through');
  if (through === undefined) throw new UsageError('close-year needs --through YYYY-MM-DD');
  return through;
}

function closeYearArgs(c: Ctx): CloseYearArgs {
  return {
    through: throughDate(c),
    by: need(c, 'as', '<human handle>'),
    reason: need(c, 'reason', '"why this year is closed"'),
    reAccount: opt(c, 're-account'),
    source: opt(c, 'source'),
  };
}

function closePlanInput(args: CloseYearArgs): { throughDate: string; retainedEarningsAccount?: string } {
  return {
    throughDate: args.through,
    ...(args.reAccount === undefined ? {} : { retainedEarningsAccount: args.reAccount }),
  };
}

function pnlStillOpen(c: Ctx, through: string): boolean {
  return !c.books.trialBalance({ asOf: through }).rows.every((r) => (r.class !== 'R' && r.class !== 'X') || r.balanceCents === 0n);
}

function proposeCloseYear(c: Ctx, args: CloseYearArgs, planned: ReturnType<Ctx['books']['planYearEndClose']>): number {
  const proposed = c.books.proposeYearEndClose({
    ...closePlanInput(args),
    ...(args.source === undefined ? {} : { source: args.source }),
  }, args.by);
  const proposal = proposed.proposal;
  if (proposal === null) fail('CONFLICT', 'closing entry was not proposed');
  return print(c, { plan: planned, proposal }, () =>
    `Year-end close through ${args.through}: net income ${planned.netIncomeCents.toString()} cents.\n` +
    `Proposed closing entry proposal:${String(proposal.id)}. A human must sign and post it, then re-run:\n` +
    `  sa close-year --through ${args.through} --as ${args.by} --reason ${JSON.stringify(args.reason)}`,
  );
}

function finalizeCloseYear(c: Ctx, args: CloseYearArgs): number {
  const done = c.books.finalizeYearEndClose({
    throughDate: args.through,
    reason: args.reason,
    ...(args.reAccount === undefined ? {} : { retainedEarningsAccount: args.reAccount }),
  }, args.by);
  return print(c, done, () =>
    `Closed through ${done.closedThrough ?? args.through}. Snapshot ${done.snapshotId}. Retained earnings ${done.retainedEarningsCents} cents.`,
  );
}

/** `sa close-year --through YYYY-MM-DD --as HUMAN --reason "..."` */
export function closeYearCommand(c: Ctx): number {
  const args = closeYearArgs(c);
  const planned = c.books.planYearEndClose(closePlanInput(args));
  if (planned.lines.length > 0 && pnlStillOpen(c, args.through)) return proposeCloseYear(c, args, planned);
  return finalizeCloseYear(c, args);
}

function exceptionSummary(report: ReturnType<Ctx['books']['closeExceptions']>): string {
  return [
    `Close exceptions as of ${report.asOfRecordedAt}`,
    `Period lock: ${report.closedThrough ?? 'open'}`,
    `Unclosed prior years: ${report.unclosedPriorYears.length === 0 ? 'none' : report.unclosedPriorYears.map((y) => `${y.year} (${String(y.entryCount)})`).join(', ')}`,
    `Late backdated entries: ${String(report.lateBackdatedEntries.length)}`,
    `Soft-close overrides: ${String(report.softCloseOverrides.length)}`,
    `Period reopenings: ${String(report.periodReopenings.length)}`,
    `Post-filing drift: ${String(report.postFilingDrift.length)}`,
    `Retained earnings delta cents: ${report.retainedEarningsDeltaCents}`,
    `Missing support packets: ${String(report.missingSupportPackets.length)}`,
  ].join('\n');
}

/** `sa close-exceptions` — CPA prior-period and close exception report. */
export function closeExceptionsCommand(c: Ctx): number {
  const report = c.books.closeExceptions();
  if (c.opts.json) {
    c.io.out(json(c.books.redactForModel(JSON.parse(json(report)) as never)));
    return 0;
  }
  return print(c, report, () => exceptionSummary(report));
}

/** `sa import-aje-v1 <file> --as HANDLE --source S-0001` */
export function importAjeV1Command(c: Ctx): number {
  const path = c.args[0];
  if (path === undefined) throw new UsageError('import-aje-v1 needs a JSON file');
  const by = need(c, 'as', '<handle>');
  const source = need(c, 'source', 'S-0001');
  const parsed: unknown = JSON.parse(c.readFile(path));
  const proposals = c.books.importAjeV1(parsed, by, source);
  return print(c, proposals, () => `Imported ${String(proposals.length)} AJE proposal(s) as atomic packets. Sign and post each one.`);
}
