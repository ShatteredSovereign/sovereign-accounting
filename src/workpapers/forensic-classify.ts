/**
 * Classify messy imported chart-of-accounts rows for forensic GL hunters.
 */
import type { ForensicAccount } from './forensic-types.ts';

const CASH_NAME = /\b(cash|checking|savings| petty cash)\b/i;
const AR_NAME = /\b(accounts receivable|\bar\b|receivable)\b/i;
const AP_NAME = /\b(accounts payable|\bap\b)\b/i;
const CONTRA_NAME = /\b(accumulated|allowance|contra)\b/i;
const FA_NAME = /\b(equipment|vehicle|furniture|machinery|computer|building|fixed asset|leasehold)\b/i;
const LOAN_NAME = /\b(loan|note payable|mortgage|notes payable)\b/i;
const SUSPENSE_NAME = /\b(uncategorized|suspense|ask my accountant)\b/i;
const RE_NAME = /retained earnings|\baaa\b/i;
const DRAW_NAME = /\b(draws?|distributions?|dividends?)\b/i;
const CASH_CODE = /^10[0-9]{2}$/;
const FA_CODE = /^1[5-7][0-9]{2}$/;
const SUSPENSE_CODES = new Set(['6900', '6999', '9999']);

/** True when the account is a cash or bank asset. */
export function isCashAccount(account: ForensicAccount): boolean {
  if (account.class !== 'A' || CONTRA_NAME.test(account.name)) return false;
  return CASH_CODE.test(account.number) || CASH_NAME.test(account.name);
}

/** True when the account is trade accounts receivable. */
export function isArAccount(account: ForensicAccount): boolean {
  return account.class === 'A' && (account.number === '1100' || AR_NAME.test(account.name));
}

/** True when the account is trade accounts payable. */
export function isApAccount(account: ForensicAccount): boolean {
  if (account.class !== 'L' || LOAN_NAME.test(account.name)) return false;
  return account.number === '2000' || AP_NAME.test(account.name);
}

/** True when the account is a depreciable fixed asset (not accumulated depreciation). */
export function isFixedAssetAccount(account: ForensicAccount): boolean {
  if (account.class !== 'A' || CONTRA_NAME.test(account.name)) return false;
  return FA_CODE.test(account.number) || FA_NAME.test(account.name);
}

/** True when the account is a loan, note, or mortgage payable. */
export function isLoanAccount(account: ForensicAccount): boolean {
  return account.class === 'L' && LOAN_NAME.test(account.name);
}

/** True when the account is uncategorized suspense. */
export function isSuspenseAccount(account: ForensicAccount): boolean {
  return SUSPENSE_CODES.has(account.number) || SUSPENSE_NAME.test(account.name);
}

/** True when the account is retained earnings or AAA. */
export function isRetainedEarningsAccount(account: ForensicAccount): boolean {
  return account.class === 'E' && (RE_NAME.test(account.name) || account.number === '3100');
}

/** True when the account is owner draws or distributions. */
export function isDistributionAccount(account: ForensicAccount): boolean {
  return account.class === 'E' && DRAW_NAME.test(account.name);
}

/** Pick the retained-earnings account, else the first non-draw equity account. */
export function resolveForensicReAccount(accounts: readonly ForensicAccount[]): ForensicAccount | null {
  const named = accounts.find(isRetainedEarningsAccount);
  if (named !== undefined) return named;
  return accounts.find((a) => a.class === 'E' && !isDistributionAccount(a)) ?? null;
}
