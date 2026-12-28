/**
 * Rollforward tie-out and retained-earnings break detector.
 */
import { buildIncomeStatement } from '../core/financial-statements.ts';
import type { TrialBalance } from '../core/reports.ts';
import { formatMoney } from '../core/money.ts';
import { isDistributionAccount, resolveForensicReAccount } from './forensic-classify.ts';
import type { ForensicAccount, ForensicFinding } from './forensic-types.ts';

/** Inputs for the prior-year to current-year retained-earnings rollforward. */
export interface ReTieOutScanInput {
  readonly accounts: readonly ForensicAccount[];
  readonly priorYearEndTb: TrialBalance;
  readonly priorYearPeriodTb: TrialBalance;
  readonly currentYearBeginTb: TrialBalance;
  readonly taxYear: number;
}

function creditPositive(balanceCents: bigint): bigint {
  return -balanceCents;
}

function rowBalance(tb: TrialBalance, account: string): bigint {
  return tb.rows.find((r) => r.account === account)?.balanceCents ?? 0n;
}

function priorPlStillOpen(tb: TrialBalance): boolean {
  return tb.rows.some((r) => (r.class === 'R' || r.class === 'X') && r.balanceCents !== 0n);
}

function priorDistributions(accounts: readonly ForensicAccount[], priorYearEndTb: TrialBalance): bigint {
  let total = 0n;
  for (const account of accounts) {
    if (!isDistributionAccount(account)) continue;
    const bal = rowBalance(priorYearEndTb, account.number);
    if (bal > 0n) total += bal;
  }
  return total;
}

function reFinding(input: {
  readonly account: ForensicAccount;
  readonly varianceCents: bigint;
  readonly taxYear: number;
  readonly expected: bigint;
  readonly actual: bigint;
}): ForensicFinding {
  return {
    id: `re_break:${input.account.number}`,
    kind: 're_break',
    account: input.account.number,
    accountName: input.account.name,
    varianceCents: input.varianceCents,
    summary: `Retained earnings break for ${String(input.taxYear)}: beginning ${formatMoney(input.actual)} vs expected ${formatMoney(input.expected)} (variance ${formatMoney(input.varianceCents)}).`,
    deterministicAje: true,
  };
}

/**
 * Compare prior-year ending equity plus prior net income with current-year
 * beginning retained earnings. Flags any non-zero cent variance.
 */
export function detectRetainedEarningsBreak(input: ReTieOutScanInput): ForensicFinding | null {
  if (input.priorYearEndTb.rows.length === 0) return null;
  const re = resolveForensicReAccount(input.accounts);
  if (re === null) return null;
  const priorEnding = creditPositive(rowBalance(input.priorYearEndTb, re.number));
  const priorNi = buildIncomeStatement(input.priorYearPeriodTb).netIncomeCents;
  const rolledNi = priorPlStillOpen(input.priorYearEndTb) ? priorNi : 0n;
  const distributions = priorDistributions(input.accounts, input.priorYearEndTb);
  const expected = priorEnding + rolledNi - distributions;
  const actual = creditPositive(rowBalance(input.currentYearBeginTb, re.number));
  const varianceCents = actual - expected;
  if (varianceCents === 0n) return null;
  return reFinding({ account: re, varianceCents, taxYear: input.taxYear, expected, actual });
}
