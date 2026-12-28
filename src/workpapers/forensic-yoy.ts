/**
 * Year-over-year variance detector and single-transaction outlier spikes.
 */
import type { LedgerAccount, TrialBalance } from '../core/reports.ts';
import { formatMoney } from '../core/money.ts';
import { absCents, type ForensicFinding } from './forensic-types.ts';

function exceedsPct(deltaAbs: bigint, baseAbs: bigint, pct: bigint): boolean {
  if (baseAbs === 0n) return deltaAbs > 0n;
  return deltaAbs * 100n >= baseAbs * pct;
}

function periodAmount(tb: TrialBalance, account: string): bigint {
  return tb.rows.find((r) => r.account === account)?.balanceCents ?? 0n;
}

function yoyFinding(input: {
  readonly account: string;
  readonly name: string;
  readonly current: bigint;
  readonly prior: bigint;
  readonly delta: bigint;
}): ForensicFinding {
  return {
    id: `yoy_variance:${input.account}`,
    kind: 'yoy_variance',
    account: input.account,
    accountName: input.name,
    varianceCents: input.delta,
    summary: `YoY variance on ${input.account} ${input.name}: current ${formatMoney(input.current)} vs prior ${formatMoney(input.prior)} (delta ${formatMoney(input.delta)}).`,
    deterministicAje: false,
  };
}

/** Flag accounts whose YoY change meets both the percent and dollar thresholds. */
export function detectYoyVariances(
  currentTb: TrialBalance,
  priorTb: TrialBalance,
  pctThreshold: bigint,
  dollarThresholdCents: bigint,
): ForensicFinding[] {
  const accounts = new Set([...currentTb.rows, ...priorTb.rows].map((r) => r.account));
  const out: ForensicFinding[] = [];
  for (const account of [...accounts].sort()) {
    const current = periodAmount(currentTb, account);
    const prior = periodAmount(priorTb, account);
    const delta = current - prior;
    const deltaAbs = absCents(delta);
    if (deltaAbs < dollarThresholdCents) continue;
    if (!exceedsPct(deltaAbs, absCents(prior), pctThreshold)) continue;
    const name = currentTb.rows.find((r) => r.account === account)?.name
      ?? priorTb.rows.find((r) => r.account === account)?.name
      ?? account;
    out.push(yoyFinding({ account, name, current, prior, delta }));
  }
  return out;
}

function medianAbs(amounts: readonly bigint[]): bigint {
  if (amounts.length === 0) return 0n;
  const sorted = [...amounts].map(absCents).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const mid = Math.floor(sorted.length / 2);
  const hi = sorted[mid] ?? 0n;
  if (sorted.length % 2 === 1) return hi;
  const lo = sorted[mid - 1] ?? 0n;
  return (lo + hi) / 2n;
}

const MIN_LINES_FOR_MEDIAN = 3;

function outlierFinding(
  ledger: LedgerAccount,
  line: LedgerAccount['lines'][number],
  median: bigint,
  multiple: bigint,
): ForensicFinding {
  return {
    id: `txn_outlier:${ledger.account}:${String(line.entry)}`,
    kind: 'txn_outlier',
    account: ledger.account,
    accountName: ledger.name,
    varianceCents: line.amountCents,
    summary: `Outlier posting of ${formatMoney(line.amountCents)} on ${ledger.account} ${ledger.name} exceeds ${multiple.toString()}x the account median ${formatMoney(median)}.`,
    deterministicAje: false,
  };
}

function collectLedgerOutliers(ledger: LedgerAccount, multiple: bigint, out: ForensicFinding[]): void {
  if (ledger.lines.length < MIN_LINES_FOR_MEDIAN) return;
  const median = medianAbs(ledger.lines.map((l) => l.amountCents));
  if (median === 0n) return;
  for (const line of ledger.lines) {
    if (absCents(line.amountCents) <= median * multiple) continue;
    out.push(outlierFinding(ledger, line, median, multiple));
  }
}

/** Flag single postings larger than `multiple` times the account median. */
export function detectTxnOutliers(ledgers: readonly LedgerAccount[], multiple: bigint): ForensicFinding[] {
  const out: ForensicFinding[] = [];
  for (const ledger of ledgers) collectLedgerOutliers(ledger, multiple, out);
  return out;
}
