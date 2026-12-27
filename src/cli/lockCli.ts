/**
 * `sa lock` — Prior-Year Hard Lock / period close from the CLI.
 * `sa lock` or `sa lock status` prints the current cutoff. `sa lock --year YYYY`
 * or `--through DATE` closes books through that date. Only a human may lock.
 */
import { fail } from '../core/errors.ts';
import { need, opt, print, UsageError, type Ctx } from './context.ts';

function resolveThroughDate(c: Ctx): string | undefined {
  const through = opt(c, 'through');
  const year = opt(c, 'year');
  if (through !== undefined && year !== undefined) {
    throw new UsageError('use either --through YYYY-MM-DD or --year YYYY, not both');
  }
  if (through !== undefined) return through;
  if (year === undefined) return undefined;
  if (!/^[0-9]{4}$/.test(year)) throw new UsageError('--year must be a four-digit year');
  return `${year}-12-31`;
}

function lockStatus(c: Ctx): number {
  const state = c.books.periodLock();
  return print(c, state, () => {
    if (state.closedThrough === null) return 'Period lock: open (no Prior-Year Hard Lock).';
    const last = state.history[state.history.length - 1];
    const who = last === undefined ? '' : ` by ${last.by}`;
    return `Period lock: closed through ${state.closedThrough}${who}. Ordinary book entries dated on or before that date are refused.`;
  });
}

/** Handles `sa lock` / `sa lock status` and `sa lock --year|--through`. */
export const lockCommand = (c: Ctx): number => {
  if (c.args[0] === 'status') return lockStatus(c);
  const throughDate = resolveThroughDate(c);
  if (throughDate === undefined) return lockStatus(c);
  const reason = need(c, 'reason', '"why this period is closed"');
  const by = need(c, 'as', '<human handle>');
  const state = c.books.closePeriod({ throughDate, reason }, by);
  if (state.closedThrough === null) fail('INVALID_INPUT', 'period lock did not record a cutoff');
  return print(c, state, () => `Locked books through ${state.closedThrough}. Backdated book entries into the closed period will be refused.`);
};
