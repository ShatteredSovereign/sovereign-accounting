/**
 * S-Corp Shareholder Basis (IRC §1367 ordering) & Owner Commingling Detector.
 */
import { fail } from '../core/errors.ts';
import { assertCents } from '../core/money.ts';
import type {
  ComminglingCandidate,
  ComminglingFlag,
  ScorpBasisInput,
  ScorpBasisResult,
} from './types.ts';
import { assertFiniteInt, assertNonEmptyStr, assertNonNegCents } from './validate.ts';

const MIN_SCORP_YEAR = 1980;
const MAX_SCORP_YEAR = 2200;

function absorb(amount: bigint, pool: bigint): { readonly remaining: bigint; readonly absorbed: bigint; readonly poolAfter: bigint } {
  if (amount <= 0n || pool <= 0n) return { remaining: amount, absorbed: 0n, poolAfter: pool };
  const absorbed = amount <= pool ? amount : pool;
  return { remaining: amount - absorbed, absorbed, poolAfter: pool - absorbed };
}

function absorbStockThenDebt(
  amount: bigint,
  stock: bigint,
  debt: bigint,
): { readonly stockAfter: bigint; readonly debtAfter: bigint; readonly absorbed: bigint; readonly remaining: bigint } {
  const s = absorb(amount, stock);
  const d = absorb(s.remaining, debt);
  return { stockAfter: s.poolAfter, debtAfter: d.poolAfter, absorbed: s.absorbed + d.absorbed, remaining: d.remaining };
}

/** Computes S-Corp shareholder stock + debt basis per IRC §1367 strict ordering. */
export function computeScorpBasis(input: ScorpBasisInput): ScorpBasisResult {
  const shareholderName = assertNonEmptyStr(input.shareholderName, 'shareholderName');
  const taxYear = assertFiniteInt(input.taxYear, 'taxYear', MIN_SCORP_YEAR, MAX_SCORP_YEAR);
  const begStock = assertNonNegCents(input.beginningStockBasisCents, 'beginningStockBasisCents');
  const begDebt = assertNonNegCents(input.beginningDebtBasisCents, 'beginningDebtBasisCents');
  const debtFace = assertNonNegCents(input.beginningDebtFaceCents ?? begDebt, 'beginningDebtFaceCents');
  if (begDebt > debtFace) fail('INVALID_INPUT', 'beginningDebtBasisCents cannot exceed beginningDebtFaceCents');

  const income = assertNonNegCents(input.incomeIncreasesCents, 'incomeIncreasesCents');
  const dist = assertNonNegCents(input.distributionsCents, 'distributionsCents');
  const nonDed = assertNonNegCents(input.nonDeductibleExpensesCents, 'nonDeductibleExpensesCents');
  const losses = assertNonNegCents(input.lossesAndDeductionsCents, 'lossesAndDeductionsCents');

  const netIncrease = income - dist - nonDed - losses;
  const debtGap = debtFace - begDebt;
  const debtRestored = netIncrease > 0n && debtGap > 0n ? (netIncrease < debtGap ? netIncrease : debtGap) : 0n;
  const stockAfterIncome = begStock + (income - debtRestored);
  const dStep = absorb(dist, stockAfterIncome);
  const ndStep = absorbStockThenDebt(nonDed, dStep.poolAfter, begDebt + debtRestored);
  const lStep = absorbStockThenDebt(losses, ndStep.stockAfter, ndStep.debtAfter);

  return {
    shareholderName,
    taxYear,
    debtBasisRestoredCents: debtRestored,
    stockBasisAfterIncomeCents: stockAfterIncome,
    endingStockBasisCents: lStep.stockAfter,
    endingDebtBasisCents: lStep.debtAfter,
    excessDistributionCapitalGainCents: dStep.remaining,
    capitalGainAlert: dStep.remaining > 0n,
    allowedLossCents: lStep.absorbed,
    suspendedLossCarryforwardCents: lStep.remaining,
  };
}

const COMMINGLING_RULES: readonly { readonly pattern: RegExp; readonly reason: string }[] = [
  { pattern: /\b(venmo|zelle|cash\s*app|paypal\s*personal)\b/i, reason: 'Peer-to-peer transfer requires owner-draw vs business substantiation' },
  { pattern: /\b(owner\s*draw|shareholder\s*draw|personal\s*transfer|atm\s*withdrawal)\b/i, reason: 'Direct owner draw or cash withdrawal detected' },
  { pattern: /\b(grocery|supermarket|liquor|spa|salon|netflix|spotify|personal)\b/i, reason: 'Likely personal expense charged to business account' },
];

/** Scans candidate transactions for potential owner commingling / personal draws. */
export function detectOwnerCommingling(candidates: readonly ComminglingCandidate[]): {
  readonly flags: readonly ComminglingFlag[];
  readonly totalFlaggedCents: bigint;
} {
  const flags: ComminglingFlag[] = [];
  let total = 0n;
  for (const tx of candidates) {
    const amt = assertCents(tx.amountCents, 'tx.amountCents');
    const rule = COMMINGLING_RULES.find((r) => r.pattern.test(tx.description));
    if (rule !== undefined) {
      flags.push({ id: tx.id, date: tx.date, description: tx.description, amountCents: amt, account: tx.account, reason: rule.reason });
      total += amt < 0n ? -amt : amt;
    }
  }
  return { flags, totalFlaggedCents: total };
}
