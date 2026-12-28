/**
 * Flexible year-end close planner. Arbitrary close dates are allowed; nothing
 * rolls over automatically on January 1. All amounts are bigint cents.
 */
import { fail } from './errors.ts';
import { buildIncomeStatement } from './financial-statements.ts';
import type { TrialBalance, TrialBalanceRow } from './reports.ts';
import { isoDate } from './validate.ts';

/** One planned closing line: debit positive, credit negative, integer cents. */
export interface ClosingLine {
  readonly account: string;
  readonly amountCents: bigint;
}

/** Balanced year-end close plan that zeros revenue and expense into retained earnings. */
export interface YearEndClosePlan {
  readonly throughDate: string;
  readonly retainedEarningsAccount: string;
  readonly netIncomeCents: bigint;
  readonly lines: readonly ClosingLine[];
  readonly revenueExpenseZeroed: boolean;
}

function closingLineFor(row: TrialBalanceRow): ClosingLine | null {
  if (row.class !== 'R' && row.class !== 'X') return null;
  if (row.balanceCents === 0n) return null;
  return { account: row.account, amountCents: -row.balanceCents };
}

function netOf(lines: readonly ClosingLine[]): bigint {
  return lines.reduce((sum, line) => sum + line.amountCents, 0n);
}

/**
 * Build a balanced closing entry from a trial balance as of `throughDate`.
 * Revenue and expense balances are reversed; the offset posts to retained earnings.
 */
export function planYearEndClose(input: {
  readonly trialBalance: TrialBalance;
  readonly throughDate: string;
  readonly retainedEarningsAccount: string;
}): YearEndClosePlan {
  const throughDate = isoDate(input.throughDate, 'through');
  const re = input.retainedEarningsAccount.trim();
  if (re === '') fail('INVALID_INPUT', 'retained earnings account is required');
  const income = buildIncomeStatement(input.trialBalance);
  const lines: ClosingLine[] = [];
  for (const row of input.trialBalance.rows) {
    const line = closingLineFor(row);
    if (line !== null) lines.push(line);
  }
  if (lines.length === 0) {
    return {
      throughDate,
      retainedEarningsAccount: re,
      netIncomeCents: income.netIncomeCents,
      lines: [],
      revenueExpenseZeroed: true,
    };
  }
  const pnlNet = netOf(lines);
  lines.push({ account: re, amountCents: -pnlNet });
  if (netOf(lines) !== 0n) fail('UNBALANCED', 'year-end closing lines do not balance to the cent');
  if (lines.length < 2) fail('UNBALANCED', 'year-end close needs a retained-earnings offset');
  return {
    throughDate,
    retainedEarningsAccount: re,
    netIncomeCents: income.netIncomeCents,
    lines,
    revenueExpenseZeroed: false,
  };
}

/** True when every revenue and expense account on the trial balance is zero. */
export function profitAndLossIsClosed(tb: TrialBalance): boolean {
  return tb.rows.every((row) => (row.class !== 'R' && row.class !== 'X') || row.balanceCents === 0n);
}

function explicitRetainedEarnings(
  accounts: readonly { readonly number: string; readonly name: string; readonly class: string }[],
  explicit: string,
): string {
  const found = accounts.find((a) => a.number === explicit);
  if (found === undefined) fail('NOT_FOUND', `no account ${explicit}`);
  if (found.class !== 'E') fail('INVALID_INPUT', `account ${found.number} is not equity`);
  return found.number;
}

function defaultRetainedEarnings(
  accounts: readonly { readonly number: string; readonly name: string; readonly class: string }[],
): string {
  const named = accounts.find((a) => a.class === 'E' && /retained earnings|\baaa\b/i.test(a.name));
  if (named !== undefined) return named.number;
  const code3100 = accounts.find((a) => a.number === '3100' && a.class === 'E');
  if (code3100 !== undefined) return code3100.number;
  fail('NOT_FOUND', 'no retained earnings account; add one or pass --re-account');
}

/** Pick a retained-earnings account: explicit number, name match, then 3100. */
export function resolveRetainedEarningsAccount(
  accounts: readonly { readonly number: string; readonly name: string; readonly class: string }[],
  explicit?: string,
): string {
  if (explicit !== undefined && explicit.trim() !== '') return explicitRetainedEarnings(accounts, explicit.trim());
  return defaultRetainedEarnings(accounts);
}
