/**
 * Deterministic bank/statement reconciliation engine and year-end carryforward parity gate.
 * All balances are exact bigint cents (FM-018, FM-023). Zero I/O, zero runtime dependencies.
 */
import { fail } from './errors.ts';
import type { AccountClass } from './events.ts';
import { assertCents } from './money.ts';

/** One transaction line from a bank or card statement. */
export interface StatementItem {
  readonly id: string;
  readonly date: string;
  readonly amountCents: bigint;
  readonly description: string;
}

/** One posted ledger line for the bank or card account being reconciled. */
export interface LedgerItem {
  readonly entryRef: string;
  readonly date: string;
  readonly amountCents: bigint;
  readonly memo: string;
}

/** Input to reconcileStatement. */
export interface ReconcileInput {
  readonly account: string;
  readonly statementDate: string;
  readonly openingBalanceCents: bigint;
  readonly statementEndingCents: bigint;
  readonly statementItems: readonly StatementItem[];
  readonly ledgerItems: readonly LedgerItem[];
}

/** One matched pair linking a statement row to its posted ledger entry. */
export interface MatchedItem {
  readonly statementId: string;
  readonly entryRef: string;
  readonly date: string;
  readonly amountCents: bigint;
}

/** Deterministic reconciliation result with exact penny difference and exception lists. */
export interface ReconciliationReport {
  readonly account: string;
  readonly statementDate: string;
  readonly openingBalanceCents: bigint;
  readonly statementEndingCents: bigint;
  readonly clearedLedgerEndingCents: bigint;
  readonly bookEndingCents: bigint;
  readonly outstandingDepositsCents: bigint;
  readonly outstandingWithdrawalsCents: bigint;
  readonly differenceCents: bigint;
  readonly reconciled: boolean;
  readonly matched: readonly MatchedItem[];
  readonly unmatchedStatement: readonly StatementItem[];
  readonly unclearedLedger: readonly LedgerItem[];
}

/** One permanent balance-sheet account balance used in year-end carryforward checks. */
export interface PermanentAccountBalance {
  readonly account: string;
  readonly class: AccountClass;
  readonly balanceCents: bigint;
}

/** Input to verifyCarryforwardParity (prior year ending -> next year opening). */
export interface CarryforwardParityInput {
  readonly priorYear: number;
  readonly nextYear: number;
  readonly priorRetainedEarningsCents: bigint;
  readonly priorNetIncomeCents: bigint;
  readonly priorDistributionsCents: bigint;
  readonly nextOpeningRetainedEarningsCents: bigint;
  readonly priorPermanentBalances: readonly PermanentAccountBalance[];
  readonly nextOpeningBalances: readonly PermanentAccountBalance[];
}

/** One account-level or retained-earnings carryforward mismatch. */
export interface CarryforwardMismatch {
  readonly account: string;
  readonly expectedCents: bigint;
  readonly actualCents: bigint;
  readonly differenceCents: bigint;
}

/** Deterministic year-end carryforward parity gate report. */
export interface CarryforwardParityReport {
  readonly priorYear: number;
  readonly nextYear: number;
  readonly expectedRetainedEarningsCents: bigint;
  readonly actualRetainedEarningsCents: bigint;
  readonly mismatches: readonly CarryforwardMismatch[];
  readonly passed: boolean;
}

function matchStatementToLedger(
  statementItems: readonly StatementItem[],
  ledgerItems: readonly LedgerItem[],
): { matched: MatchedItem[]; unmatchedStatement: StatementItem[]; unclearedLedger: LedgerItem[] } {
  const usedLedger = new Set<number>();
  const matched: MatchedItem[] = [];
  const unmatchedStatement: StatementItem[] = [];
  for (const s of statementItems) {
    assertCents(s.amountCents, `statement item ${s.id}`);
    const idx = ledgerItems.findIndex(
      (l, i) => !usedLedger.has(i) && l.date === s.date && l.amountCents === s.amountCents,
    );
    const l = idx >= 0 ? ledgerItems[idx] : undefined;
    if (l !== undefined) {
      usedLedger.add(idx);
      matched.push({ statementId: s.id, entryRef: l.entryRef, date: s.date, amountCents: s.amountCents });
    } else {
      unmatchedStatement.push(s);
    }
  }
  const unclearedLedger = ledgerItems.filter((_, i) => !usedLedger.has(i));
  return { matched, unmatchedStatement, unclearedLedger };
}

/**
 * Reconcile a bank/card statement against posted ledger lines.
 * Reports exact cleared balance, outstanding deposits/withdrawals, unmatched statement items,
 * and reconciled = (differenceCents === 0n && unmatchedStatement.length === 0).
 */
export function reconcileStatement(input: ReconcileInput): ReconciliationReport {
  assertCents(input.openingBalanceCents, 'openingBalanceCents');
  assertCents(input.statementEndingCents, 'statementEndingCents');
  for (const l of input.ledgerItems) assertCents(l.amountCents, `ledger item ${l.entryRef}`);

  const { matched, unmatchedStatement, unclearedLedger } = matchStatementToLedger(
    input.statementItems,
    input.ledgerItems,
  );
  const matchedSum = matched.reduce((acc, m) => acc + m.amountCents, 0n);
  const clearedLedgerEndingCents = input.openingBalanceCents + matchedSum;
  const outstandingDepositsCents = unclearedLedger
    .filter((l) => l.amountCents > 0n)
    .reduce((acc, l) => acc + l.amountCents, 0n);
  const outstandingWithdrawalsCents = unclearedLedger
    .filter((l) => l.amountCents < 0n)
    .reduce((acc, l) => acc + l.amountCents, 0n);
  const bookEndingCents = clearedLedgerEndingCents + outstandingDepositsCents + outstandingWithdrawalsCents;
  const differenceCents = input.statementEndingCents - clearedLedgerEndingCents;
  return {
    account: input.account,
    statementDate: input.statementDate,
    openingBalanceCents: input.openingBalanceCents,
    statementEndingCents: input.statementEndingCents,
    clearedLedgerEndingCents,
    bookEndingCents,
    outstandingDepositsCents,
    outstandingWithdrawalsCents,
    differenceCents,
    reconciled: differenceCents === 0n && unmatchedStatement.length === 0,
    matched,
    unmatchedStatement,
    unclearedLedger,
  };
}

function comparePermanentAccounts(
  prior: readonly PermanentAccountBalance[],
  next: readonly PermanentAccountBalance[],
): CarryforwardMismatch[] {
  const nextMap = new Map<string, bigint>();
  for (const row of next) {
    assertCents(row.balanceCents, `next opening ${row.account}`);
    nextMap.set(row.account, row.balanceCents);
  }
  const mismatches: CarryforwardMismatch[] = [];
  for (const row of prior) {
    assertCents(row.balanceCents, `prior ending ${row.account}`);
    if (row.class === 'R' || row.class === 'X') continue;
    const actual = nextMap.get(row.account) ?? 0n;
    if (actual !== row.balanceCents) {
      mismatches.push({
        account: row.account,
        expectedCents: row.balanceCents,
        actualCents: actual,
        differenceCents: actual - row.balanceCents,
      });
    }
  }
  return mismatches;
}

/**
 * Deterministic year-end / carryforward parity gate.
 * Verifies prior retained earnings + net income - distributions == next-year opening retained earnings
 * and every permanent balance-sheet account rolls forward to the exact cent.
 */
export function verifyCarryforwardParity(input: CarryforwardParityInput): CarryforwardParityReport {
  if (!Number.isInteger(input.priorYear) || !Number.isInteger(input.nextYear) || input.nextYear !== input.priorYear + 1) {
    fail('INVALID_INPUT', 'nextYear must equal priorYear + 1');
  }
  assertCents(input.priorRetainedEarningsCents, 'priorRetainedEarningsCents');
  assertCents(input.priorNetIncomeCents, 'priorNetIncomeCents');
  assertCents(input.priorDistributionsCents, 'priorDistributionsCents');
  assertCents(input.nextOpeningRetainedEarningsCents, 'nextOpeningRetainedEarningsCents');

  const expectedRetainedEarningsCents =
    input.priorRetainedEarningsCents + input.priorNetIncomeCents - input.priorDistributionsCents;
  const mismatches = comparePermanentAccounts(input.priorPermanentBalances, input.nextOpeningBalances);
  if (input.nextOpeningRetainedEarningsCents !== expectedRetainedEarningsCents) {
    mismatches.unshift({
      account: 'RETAINED_EARNINGS',
      expectedCents: expectedRetainedEarningsCents,
      actualCents: input.nextOpeningRetainedEarningsCents,
      differenceCents: input.nextOpeningRetainedEarningsCents - expectedRetainedEarningsCents,
    });
  }
  return {
    priorYear: input.priorYear,
    nextYear: input.nextYear,
    expectedRetainedEarningsCents,
    actualRetainedEarningsCents: input.nextOpeningRetainedEarningsCents,
    mismatches,
    passed: mismatches.length === 0,
  };
}
