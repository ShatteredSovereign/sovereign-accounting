/**
 * Deterministic integer-cent Loan Amortization & Principal/Interest Split JE generator.
 */
import { fail } from '../core/errors.ts';
import type { LoanAmortInput, LoanAmortResult, LoanAmortRow, ScheduleJeProposal } from './types.ts';
import {
  addMonthsIso,
  assertFiniteInt,
  assertIsoDate,
  assertNonEmptyStr,
  assertNonNegCents,
  assertPosCents,
  buildBalancedJe,
} from './validate.ts';

const MAX_RATE_BPS = 100_000;
const MAX_TERM_MONTHS = 600;
const MONTHLY_BPS_DIVISOR = 120_000;
const MONTHLY_BPS_DIVISOR_BIG = 120_000n;
const MONTHLY_BPS_HALF_BIG = 60_000n;

function computeBasePiPayment(principalCents: bigint, annualRateBps: number, termMonths: number): bigint {
  if (annualRateBps === 0) {
    return (principalCents + BigInt(termMonths) - 1n) / BigInt(termMonths);
  }
  const r = annualRateBps / MONTHLY_BPS_DIVISOR;
  const factor = Math.pow(1 + r, termMonths);
  const pmt = (Number(principalCents) * r * factor) / (factor - 1);
  if (!Number.isFinite(pmt) || pmt <= 0) {
    fail('INVALID_INPUT', 'Unable to compute finite loan payment for given parameters');
  }
  return BigInt(Math.round(pmt));
}

function monthlyInterestCents(balance: bigint, annualRateBps: number): bigint {
  if (annualRateBps === 0) return 0n;
  return (balance * BigInt(annualRateBps) + MONTHLY_BPS_HALF_BIG) / MONTHLY_BPS_DIVISOR_BIG;
}

/** Builds a balanced payment-split JE for a single amortization row. */
export function buildLoanPaymentJe(
  loanName: string,
  row: LoanAmortRow,
  accounts?: LoanAmortInput['accounts'],
): ScheduleJeProposal {
  return buildBalancedJe(`Loan payment #${row.period} — ${loanName}`, row.paymentDate, [
    { account: accounts?.loanLiabilityAccount ?? '2500', amountCents: row.principalCents, memo: 'Principal reduction' },
    { account: accounts?.interestExpenseAccount ?? '7100', amountCents: row.interestCents, memo: 'Interest expense' },
    { account: accounts?.escrowAccount ?? '1350', amountCents: row.escrowCents, memo: 'Escrow deposit' },
    { account: accounts?.cashAccount ?? '1010', amountCents: -row.paymentCents, memo: 'Total loan disbursement' },
  ]);
}

interface AmortBuildParams {
  readonly principal: bigint;
  readonly rateBps: number;
  readonly termMonths: number;
  readonly startDate: string;
  readonly regularPi: bigint;
  readonly escrow: bigint;
}

function buildAmortSchedule(p: AmortBuildParams): {
  readonly schedule: readonly LoanAmortRow[];
  readonly totalInterest: bigint;
  readonly totalEscrow: bigint;
  readonly totalPayments: bigint;
} {
  let balance = p.principal;
  let totalInterest = 0n;
  let totalEscrow = 0n;
  let totalPayments = 0n;
  const schedule: LoanAmortRow[] = [];

  for (let period = 1; period <= p.termMonths; period += 1) {
    const interest = monthlyInterestCents(balance, p.rateBps);
    const isFinal = period === p.termMonths;
    let princ = isFinal ? balance : p.regularPi - interest;
    if (princ <= 0n && !isFinal) {
      fail('INVALID_INPUT', 'Regular payment does not cover monthly interest (negative amortization)');
    }
    if (princ > balance) princ = balance;
    const payment = princ + interest + p.escrow;
    const ending = balance - princ;
    schedule.push({
      period,
      paymentDate: addMonthsIso(p.startDate, period - 1),
      openingBalanceCents: balance,
      paymentCents: payment,
      principalCents: princ,
      interestCents: interest,
      escrowCents: p.escrow,
      endingBalanceCents: ending,
    });
    balance = ending;
    totalInterest += interest;
    totalEscrow += p.escrow;
    totalPayments += payment;
  }
  return { schedule, totalInterest, totalEscrow, totalPayments };
}

/** Computes a full integer-cent amortization schedule with final-penny absorption. */
export function computeLoanAmortization(input: LoanAmortInput): LoanAmortResult {
  const loanName = assertNonEmptyStr(input.loanName, 'loanName');
  const principal = assertPosCents(input.principalCents, 'principalCents');
  const rateBps = assertFiniteInt(input.annualRateBps, 'annualRateBps', 0, MAX_RATE_BPS);
  const termMonths = assertFiniteInt(input.termMonths, 'termMonths', 1, MAX_TERM_MONTHS);
  const startDate = assertIsoDate(input.startDate, 'startDate');
  const escrow = assertNonNegCents(input.escrowCents ?? 0n, 'escrowCents');
  const regularPi = input.paymentOverrideCents !== undefined
    ? assertPosCents(input.paymentOverrideCents, 'paymentOverrideCents')
    : computeBasePiPayment(principal, rateBps, termMonths);

  const built = buildAmortSchedule({ principal, rateBps, termMonths, startDate, regularPi, escrow });
  const firstRow = built.schedule[0];
  if (firstRow === undefined) fail('INVALID_INPUT', 'Amortization schedule cannot be empty');

  return {
    loanName,
    principalCents: principal,
    annualRateBps: rateBps,
    termMonths,
    regularPaymentCents: regularPi + escrow,
    totalInterestCents: built.totalInterest,
    totalEscrowCents: built.totalEscrow,
    totalPaymentsCents: built.totalPayments,
    schedule: built.schedule,
    firstPaymentJe: buildLoanPaymentJe(loanName, firstRow, input.accounts),
  };
}
