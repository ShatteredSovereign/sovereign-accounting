/**
 * GL offset hunter for abnormal signs and large uncategorized suspense balances.
 */
import type { TrialBalance, TrialBalanceRow } from '../core/reports.ts';
import { formatMoney } from '../core/money.ts';
import {
  isApAccount,
  isArAccount,
  isCashAccount,
  isSuspenseAccount,
} from './forensic-classify.ts';
import { absCents, type ForensicAccount, type ForensicFinding, type ForensicFindingKind } from './forensic-types.ts';

const CONTRA_NAME = /\b(accumulated|allowance|contra)\b/i;

function accountOf(accounts: readonly ForensicAccount[], number: string): ForensicAccount | undefined {
  return accounts.find((a) => a.number === number);
}

function finding(
  kind: ForensicFindingKind,
  row: TrialBalanceRow,
  summary: string,
  deterministicAje: boolean,
): ForensicFinding {
  return {
    id: `${kind}:${row.account}`,
    kind,
    account: row.account,
    accountName: row.name,
    varianceCents: row.balanceCents,
    summary,
    deterministicAje,
  };
}

function cashFinding(row: TrialBalanceRow): ForensicFinding {
  return finding('negative_cash', row, `Negative cash on ${row.account} ${row.name}: ${formatMoney(row.balanceCents)}.`, false);
}

function arFinding(row: TrialBalanceRow): ForensicFinding {
  return finding('negative_ar', row, `Negative AR on ${row.account} ${row.name}: ${formatMoney(row.balanceCents)}.`, false);
}

function apFinding(row: TrialBalanceRow): ForensicFinding {
  return finding('negative_ap', row, `Negative AP on ${row.account} ${row.name}: ${formatMoney(-row.balanceCents)}.`, false);
}

function abnormalFinding(row: TrialBalanceRow): ForensicFinding {
  return finding(
    'abnormal_sign',
    row,
    `Abnormal-sign ${row.class === 'A' ? 'asset' : 'liability'} balance on ${row.account} ${row.name}: ${formatMoney(row.balanceCents)}.`,
    false,
  );
}

function tradeSignFinding(row: TrialBalanceRow, account: ForensicAccount): ForensicFinding | null {
  if (isCashAccount(account) && row.balanceCents < 0n) return cashFinding(row);
  if (isArAccount(account) && row.balanceCents < 0n) return arFinding(row);
  if (isApAccount(account) && row.balanceCents > 0n) return apFinding(row);
  return null;
}

function abnormalAsset(row: TrialBalanceRow, account: ForensicAccount): boolean {
  if (account.class !== 'A' || row.balanceCents >= 0n) return false;
  if (CONTRA_NAME.test(account.name)) return false;
  return !isCashAccount(account) && !isArAccount(account);
}

function abnormalLiability(row: TrialBalanceRow, account: ForensicAccount): boolean {
  return account.class === 'L' && row.balanceCents > 0n && !isApAccount(account);
}

function signFinding(row: TrialBalanceRow, account: ForensicAccount): ForensicFinding | null {
  const trade = tradeSignFinding(row, account);
  if (trade !== null) return trade;
  if (abnormalAsset(row, account) || abnormalLiability(row, account)) return abnormalFinding(row);
  return null;
}

/** Detect negative cash/AP/AR and other abnormal-sign asset or liability balances. */
export function detectAbnormalSigns(tb: TrialBalance, accounts: readonly ForensicAccount[]): ForensicFinding[] {
  const out: ForensicFinding[] = [];
  for (const row of tb.rows) {
    const account = accountOf(accounts, row.account);
    if (account === undefined) continue;
    const hit = signFinding(row, account);
    if (hit !== null) out.push(hit);
  }
  return out;
}

/** Detect large uncategorized 6999 / 9999 / named suspense balances. */
export function detectSuspenseBalances(
  tb: TrialBalance,
  accounts: readonly ForensicAccount[],
  thresholdCents: bigint,
): ForensicFinding[] {
  const out: ForensicFinding[] = [];
  for (const row of tb.rows) {
    const account = accountOf(accounts, row.account);
    if (account === undefined || !isSuspenseAccount(account)) continue;
    if (absCents(row.balanceCents) < thresholdCents) continue;
    out.push(finding(
      'suspense_balance',
      row,
      `Large uncategorized balance on ${row.account} ${row.name}: ${formatMoney(row.balanceCents)}.`,
      true,
    ));
  }
  return out;
}
