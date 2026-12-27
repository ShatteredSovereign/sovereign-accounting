/**
 * Prior-year trial-balance opening: keep balance-sheet accounts and close P&L into
 * retained earnings so the new fiscal year starts at zero revenue and expense.
 */
import type { Books } from '../core/books.ts';
import type { AccountClass } from '../core/events.ts';
import type { MigrationAccount, MigrationSplit, MigrationTransaction, ParsedMigration } from './types.ts';

const RE_NAME = /retained earnings|\baaa\b/i;
const DRAWS_NAME = /draw|distribution/i;

/** True when the opening date is the first day of a calendar fiscal year. */
export function isFiscalYearStart(openingDate: string): boolean {
  return openingDate.endsWith('-01-01');
}

function classOf(account: MigrationAccount | undefined, code: string): AccountClass {
  if (account !== undefined) return account.suggestedClass;
  const prefix = code.charAt(0);
  if (prefix === '1') return 'A';
  if (prefix === '2') return 'L';
  if (prefix === '3') return 'E';
  if (prefix === '4') return 'R';
  return 'X';
}

function isPlClass(cls: AccountClass): boolean {
  return cls === 'R' || cls === 'X';
}

function accountsByCode(parsed: ParsedMigration): Map<string, MigrationAccount> {
  return new Map(parsed.accounts.filter((a) => a.code !== '').map((a) => [a.code, a]));
}

function accountsByName(parsed: ParsedMigration): Map<string, MigrationAccount> {
  return new Map(parsed.accounts.map((a) => [a.name.toLowerCase(), a]));
}

function splitClass(
  split: MigrationSplit,
  byCode: ReadonlyMap<string, MigrationAccount>,
  byName: ReadonlyMap<string, MigrationAccount>,
): AccountClass {
  const acct = (split.accountCode !== '' ? byCode.get(split.accountCode) : undefined) ?? byName.get(split.accountName.toLowerCase());
  return classOf(acct, split.accountCode);
}

/** True when any imported split belongs to a revenue or expense account. */
export function trialBalanceHasProfitAndLoss(parsed: ParsedMigration): boolean {
  const byCode = accountsByCode(parsed);
  const byName = accountsByName(parsed);
  return parsed.transactions.some((tx) => tx.splits.some((s) => isPlClass(splitClass(s, byCode, byName))));
}

function findRetainedEarnings(
  books: Books,
  parsed: ParsedMigration,
): { code: string; name: string } {
  const imported = parsed.accounts.find((a) => RE_NAME.test(a.name) && a.suggestedClass === 'E');
  if (imported !== undefined) return { code: imported.code !== '' ? imported.code : '3100', name: imported.name };
  const live = books.accounts().find((a) => RE_NAME.test(a.name) && a.class === 'E');
  if (live !== undefined) return { code: live.number, name: live.name };
  const threeOne = books.accounts().find((a) => a.number === '3100' && a.class === 'E' && !DRAWS_NAME.test(a.name));
  if (threeOne !== undefined) return { code: threeOne.number, name: threeOne.name };
  return { code: '3100', name: 'Retained Earnings' };
}

function ensureRetainedEarningsAccount(parsed: ParsedMigration, re: { code: string; name: string }): MigrationAccount[] {
  if (parsed.accounts.some((a) => a.code === re.code || a.name.toLowerCase() === re.name.toLowerCase())) {
    return [...parsed.accounts];
  }
  return [...parsed.accounts, { code: re.code, name: re.name, sourceType: 'equity', suggestedClass: 'E' }];
}

function closeSplits(
  tx: MigrationTransaction,
  parsed: ParsedMigration,
  re: { code: string; name: string },
): MigrationSplit[] {
  const byCode = accountsByCode(parsed);
  const byName = accountsByName(parsed);
  const kept: MigrationSplit[] = [];
  let netIncomeCents = 0n;
  for (const split of tx.splits) {
    if (isPlClass(splitClass(split, byCode, byName))) {
      netIncomeCents -= split.amountCents;
      continue;
    }
    kept.push(split);
  }
  if (netIncomeCents === 0n) return kept;
  const existing = kept.find((s) => s.accountCode === re.code || s.accountName.toLowerCase() === re.name.toLowerCase());
  const closed = existing !== undefined
    ? kept.map((s) => (s === existing ? { ...s, amountCents: s.amountCents - netIncomeCents } : s))
    : [...kept, { accountName: re.name, accountCode: re.code, amountCents: -netIncomeCents, memo: 'Close prior-year net income to retained earnings' }];
  return closed.filter((s) => s.amountCents !== 0n);
}

/**
 * When a prior-year TB is posted as a fiscal-year opening, drop P&L balances and roll
 * net income into retained earnings. `--preserve-pl` leaves year-to-date P&L open.
 */
export function closePriorYearProfitAndLoss(
  books: Books,
  parsed: ParsedMigration,
  openingDate: string,
  preservePl: boolean,
): ParsedMigration {
  if (preservePl || parsed.source !== 'trial-balance') return parsed;
  if (!isFiscalYearStart(openingDate) || !trialBalanceHasProfitAndLoss(parsed)) return parsed;
  const re = findRetainedEarnings(books, parsed);
  const accounts = ensureRetainedEarningsAccount(parsed, re);
  const transactions = parsed.transactions.map((tx) => ({ ...tx, splits: closeSplits(tx, parsed, re) }))
    .filter((tx) => tx.splits.length >= 2);
  return { ...parsed, accounts, transactions, warnings: [...parsed.warnings, 'Closed prior-year P&L into retained earnings'] };
}
