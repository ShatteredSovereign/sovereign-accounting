/**
 * Detect misposted capex, loan payments, and asset disposals on messy client books.
 */
import type { LedgerAccount, LedgerLine } from '../core/reports.ts';
import { formatMoney } from '../core/money.ts';
import { isFixedAssetAccount, isLoanAccount } from './forensic-classify.ts';
import type { ForensicAccount, ForensicFinding } from './forensic-types.ts';

const CAPEX_MEMO = /\b(equipment|computer|laptop|vehicle|furniture|machinery|printer|camera|server)\b/i;
const LOAN_MEMO = /\b(loan payment|principal|note payment|mortgage payment|loan pmt)\b/i;
const DISPOSAL_MEMO = /\b(sale of (equipment|vehicle|asset)|asset disposal|sold (equipment|vehicle)|proceeds from sale)\b/i;

function finding(input: {
  readonly kind: ForensicFinding['kind'];
  readonly account: string;
  readonly accountName: string;
  readonly varianceCents: bigint;
  readonly summary: string;
}): ForensicFinding {
  return {
    id: `${input.kind}:${input.account}:${input.varianceCents.toString()}`,
    kind: input.kind,
    account: input.account,
    accountName: input.accountName,
    varianceCents: input.varianceCents,
    summary: input.summary,
    deterministicAje: input.kind === 'expensed_capex',
  };
}

function expenseLedgers(ledgers: readonly LedgerAccount[], accounts: readonly ForensicAccount[]): LedgerAccount[] {
  const expense = new Set(accounts.filter((a) => a.class === 'X').map((a) => a.number));
  return ledgers.filter((l) => expense.has(l.account));
}

function revenueLedgers(ledgers: readonly LedgerAccount[], accounts: readonly ForensicAccount[]): LedgerAccount[] {
  const revenue = new Set(accounts.filter((a) => a.class === 'R').map((a) => a.number));
  return ledgers.filter((l) => revenue.has(l.account));
}

function firstFixedAsset(accounts: readonly ForensicAccount[]): ForensicAccount | undefined {
  return accounts.find(isFixedAssetAccount);
}

function firstLoan(accounts: readonly ForensicAccount[]): ForensicAccount | undefined {
  return accounts.find(isLoanAccount);
}

function capexHit(line: LedgerLine, ledger: LedgerAccount, threshold: bigint): boolean {
  return line.amountCents >= threshold && CAPEX_MEMO.test(`${ledger.name} ${line.memo}`);
}

/** Flag fixed-asset purchases expensed at or above the capitalization threshold. */
export function detectExpensedCapex(
  ledgers: readonly LedgerAccount[],
  accounts: readonly ForensicAccount[],
  thresholdCents: bigint,
): ForensicFinding[] {
  const out: ForensicFinding[] = [];
  for (const ledger of expenseLedgers(ledgers, accounts)) {
    for (const line of ledger.lines) {
      if (!capexHit(line, ledger, thresholdCents)) continue;
      out.push(finding({
        kind: 'expensed_capex',
        account: ledger.account,
        accountName: ledger.name,
        varianceCents: line.amountCents,
        summary: `Possible expensed capital purchase of ${formatMoney(line.amountCents)} on ${ledger.account} ${ledger.name} (${line.memo}).`,
      }));
    }
  }
  return out;
}

function loanHit(line: LedgerLine, ledger: LedgerAccount): boolean {
  return line.amountCents > 0n && LOAN_MEMO.test(`${ledger.name} ${line.memo}`);
}

/** Flag loan payments booked entirely to expense instead of reducing the payable. */
export function detectMispostedLoans(
  ledgers: readonly LedgerAccount[],
  accounts: readonly ForensicAccount[],
): ForensicFinding[] {
  if (firstLoan(accounts) === undefined) return [];
  const out: ForensicFinding[] = [];
  for (const ledger of expenseLedgers(ledgers, accounts)) {
    for (const line of ledger.lines) {
      if (!loanHit(line, ledger)) continue;
      out.push(finding({
        kind: 'misposted_loan',
        account: ledger.account,
        accountName: ledger.name,
        varianceCents: line.amountCents,
        summary: `Possible loan payment of ${formatMoney(line.amountCents)} booked to expense ${ledger.account} ${ledger.name}.`,
      }));
    }
  }
  return out;
}

function disposalHit(line: LedgerLine, ledger: LedgerAccount): boolean {
  return line.amountCents < 0n && DISPOSAL_MEMO.test(`${ledger.name} ${line.memo}`);
}

function assetRemoved(ledgers: readonly LedgerAccount[], accounts: readonly ForensicAccount[]): boolean {
  const fa = new Set(accounts.filter(isFixedAssetAccount).map((a) => a.number));
  return ledgers.some((l) => fa.has(l.account) && l.lines.some((line) => line.amountCents < 0n));
}

/** Flag disposal proceeds booked to revenue with no asset removal. */
export function detectMispostedDisposals(
  ledgers: readonly LedgerAccount[],
  accounts: readonly ForensicAccount[],
): ForensicFinding[] {
  if (firstFixedAsset(accounts) === undefined || assetRemoved(ledgers, accounts)) return [];
  const out: ForensicFinding[] = [];
  for (const ledger of revenueLedgers(ledgers, accounts)) {
    for (const line of ledger.lines) {
      if (!disposalHit(line, ledger)) continue;
      out.push(finding({
        kind: 'misposted_disposal',
        account: ledger.account,
        accountName: ledger.name,
        varianceCents: -line.amountCents,
        summary: `Possible asset-disposal proceeds of ${formatMoney(-line.amountCents)} booked to revenue ${ledger.account} with no asset removal.`,
      }));
    }
  }
  return out;
}
