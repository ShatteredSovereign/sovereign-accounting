/**
 * `sa close-year`, `sa close-exceptions`, and `sa import-aje-v1`.
 * Year-end close never runs on a calendar tick; a human names the through-date.
 */
import { fail } from '../core/errors.ts';
import { json, need, opt, print, UsageError, type Ctx } from './context.ts';

function throughDate(c: Ctx): string {
  const through = opt(c, 'through');
  if (through === undefined) throw new UsageError('close-year needs --through YYYY-MM-DD');
  return through;
}

/** `sa close-year --through YYYY-MM-DD --as HUMAN --reason "..."` */
export function closeYearCommand(c: Ctx): number {
  const through = throughDate(c);
  const by = need(c, 'as', '<human handle>');
  const reason = need(c, 'reason', '"why this year is closed"');
  const reAccount = opt(c, 're-account');
  const source = opt(c, 'source');
  const planned = c.books.planYearEndClose({
    throughDate: through,
    ...(reAccount === undefined ? {} : { retainedEarningsAccount: reAccount }),
  });
  if (planned.lines.length > 0 && !c.books.trialBalance({ asOf: through }).rows.every((r) => (r.class !== 'R' && r.class !== 'X') || r.balanceCents === 0n)) {
    const proposed = c.books.proposeYearEndClose({
      throughDate: through,
      ...(reAccount === undefined ? {} : { retainedEarningsAccount: reAccount }),
      ...(source === undefined ? {} : { source }),
    }, by);
    const proposal = proposed.proposal;
    if (proposal === null) fail('CONFLICT', 'closing entry was not proposed');
    return print(c, { plan: planned, proposal }, () =>
      `Year-end close through ${through}: net income ${planned.netIncomeCents.toString()} cents.\n` +
      `Proposed closing entry proposal:${String(proposal.id)}. A human must sign and post it, then re-run:\n` +
      `  sa close-year --through ${through} --as ${by} --reason ${JSON.stringify(reason)}`,
    );
  }
  const done = c.books.finalizeYearEndClose({
    throughDate: through,
    reason,
    ...(reAccount === undefined ? {} : { retainedEarningsAccount: reAccount }),
  }, by);
  return print(c, done, () =>
    `Closed through ${done.closedThrough ?? through}. Snapshot ${done.snapshotId}. Retained earnings ${done.retainedEarningsCents} cents.`,
  );
}

/** `sa close-exceptions` — CPA prior-period and close exception report. */
export function closeExceptionsCommand(c: Ctx): number {
  const report = c.books.closeExceptions();
  if (c.opts.json) {
    c.io.out(json(c.books.redactForModel(JSON.parse(json(report)) as never)));
    return 0;
  }
  return print(c, report, () => [
    `Close exceptions as of ${report.asOfRecordedAt}`,
    `Period lock: ${report.closedThrough ?? 'open'}`,
    `Unclosed prior years: ${report.unclosedPriorYears.length === 0 ? 'none' : report.unclosedPriorYears.map((y) => `${y.year} (${String(y.entryCount)})`).join(', ')}`,
    `Late backdated entries: ${String(report.lateBackdatedEntries.length)}`,
    `Soft-close overrides: ${String(report.softCloseOverrides.length)}`,
    `Period reopenings: ${String(report.periodReopenings.length)}`,
    `Post-filing drift: ${String(report.postFilingDrift.length)}`,
    `Retained earnings delta cents: ${report.retainedEarningsDeltaCents}`,
    `Missing support packets: ${String(report.missingSupportPackets.length)}`,
  ].join('\n'));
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
