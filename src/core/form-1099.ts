/**
 * US Form 1099-NEC and 1099-MISC reporting thresholds by tax year, plus Spec D
 * filing classification: corporate exemptions with mandatory exceptions, §6050W
 * card/TPN exclusion, missing W-9 flags, and 24% backup withholding.
 * TY 2025 and prior: $600. TY 2026+: $2,000, except 1099-MISC Box 10 attorney
 * gross proceeds (IRC §6045(f)), which stays at $600.
 * Amounts are bigint cents. IRS Rev. Proc. 2025-32 / P.L. 119-21.
 */
import { fail } from './errors.ts';
import { assertCents } from './money.ts';

const MIN_TAX_YEAR = 1900;
const MAX_TAX_YEAR = 2200;
const TY_2026 = 2026;
const BACKUP_WITHHOLDING_NUM = 24n;
const BACKUP_WITHHOLDING_DEN = 100n;

/** Form 1099-NEC Box 1 / 1099-MISC general threshold for tax years through 2025 ($600.00). */
export const FORM_1099_THRESHOLD_CENTS_TY2025 = 60_000n;
/** Form 1099-NEC Box 1a / 1099-MISC general threshold for tax year 2026 and later ($2,000.00). */
export const FORM_1099_THRESHOLD_CENTS_TY2026 = 200_000n;
/** Form 1099-MISC Box 10 attorney gross proceeds threshold; unchanged in TY 2026 ($600.00). */
export const FORM_1099_MISC_BOX10_THRESHOLD_CENTS = 60_000n;

/** Payee entity classification used for 1099 corporate-exemption rules. */
export type Form1099EntityType =
  | 'individual'
  | 'sole-prop'
  | 'llc-single'
  | 'llc-disregarded'
  | 'partnership'
  | 'c-corp'
  | 's-corp'
  | 'other';

/** Payment category that selects the IRS form, box, threshold, and corporate exception. */
export type Form1099PaymentCategory =
  | 'general_services'
  | 'attorneys_fees'
  | 'attorney_gross_proceeds'
  | 'medical_health_care'
  | 'rents';

/**
 * Payment rail for Treas. Reg. §1.6041-1(a)(1)(iv) / §6050W. Card and third-party
 * network rails are reported on Form 1099-K and excluded from 1099-NEC/MISC.
 */
export type Form1099PaymentRail =
  | 'ach'
  | 'check'
  | 'wire'
  | 'cash'
  | 'credit_card'
  | 'debit_card'
  | 'paypal_goods_services'
  | 'stripe_card'
  | 'square'
  | 'third_party_network'
  | 'other';

/** One payment whose rail decides whether it belongs on 1099-NEC/MISC or 1099-K. */
export interface Form1099PaymentLine {
  readonly amountCents: bigint;
  readonly rail?: Form1099PaymentRail;
  readonly description?: string;
}

/** One Spec D 1099 classification request for a payee and tax year. */
export interface Form1099FilingInput {
  readonly taxYear: number;
  readonly entityType: Form1099EntityType;
  readonly category: Form1099PaymentCategory;
  readonly eligibleCents: bigint;
  readonly excluded6050wCardCents?: bigint;
  readonly w9OnFile?: boolean;
}

/** Deterministic Spec D 1099 filing result. */
export interface Form1099FilingResult {
  readonly taxYear: number;
  readonly entityType: Form1099EntityType;
  readonly category: Form1099PaymentCategory;
  readonly form: '1099-NEC' | '1099-MISC';
  readonly box: '1' | '1a' | '6' | '10';
  readonly thresholdCents: bigint;
  readonly eligibleCents: bigint;
  readonly excluded6050wCardCents: bigint;
  readonly reportedAmountCents: bigint;
  readonly corpExemptApplied: boolean;
  readonly reportable: boolean;
  readonly missingW9Flag: boolean;
  readonly backupWithholdingCents: bigint;
}

function assertTaxYear(taxYear: number): number {
  if (!Number.isInteger(taxYear) || taxYear < MIN_TAX_YEAR || taxYear > MAX_TAX_YEAR) {
    fail('INVALID_INPUT', `taxYear must be an integer between ${String(MIN_TAX_YEAR)} and ${String(MAX_TAX_YEAR)}`);
  }
  return taxYear;
}

function yearGeneralThresholdCents(taxYear: number): bigint {
  return taxYear >= TY_2026 ? FORM_1099_THRESHOLD_CENTS_TY2026 : FORM_1099_THRESHOLD_CENTS_TY2025;
}

/** 1099-NEC Box 1 (TY 2025 and prior) or Box 1a (TY 2026+) filing threshold in cents. */
export function form1099NecThresholdCents(taxYear: number): bigint {
  const year = assertTaxYear(taxYear);
  return year >= TY_2026 ? FORM_1099_THRESHOLD_CENTS_TY2026 : FORM_1099_THRESHOLD_CENTS_TY2025;
}

/** 1099-MISC general / Box 6 filing threshold in cents. */
export function form1099MiscGeneralThresholdCents(taxYear: number): bigint {
  const year = assertTaxYear(taxYear);
  return year >= TY_2026 ? FORM_1099_THRESHOLD_CENTS_TY2026 : FORM_1099_THRESHOLD_CENTS_TY2025;
}

/** 1099-MISC Box 10 attorney gross proceeds (IRC §6045(f)) threshold in cents. Always $600. */
export function form1099MiscBox10ThresholdCents(taxYear: number): bigint {
  assertTaxYear(taxYear);
  return FORM_1099_MISC_BOX10_THRESHOLD_CENTS;
}

function thresholdForBox(taxYear: number, box: 'nec' | 'misc' | 'misc-box10'): bigint {
  if (box === 'misc-box10') return form1099MiscBox10ThresholdCents(taxYear);
  return yearGeneralThresholdCents(assertTaxYear(taxYear));
}

/** True when a reportable total meets or exceeds the form/box threshold for the tax year. */
export function meets1099Threshold(totalCents: bigint, taxYear: number, box: 'nec' | 'misc' | 'misc-box10' = 'nec'): boolean {
  return totalCents >= thresholdForBox(taxYear, box);
}

function isCorporation(entityType: Form1099EntityType): boolean {
  return entityType === 'c-corp' || entityType === 's-corp';
}

const CORP_EXCEPTION_CATEGORIES: ReadonlySet<Form1099PaymentCategory> = new Set([
  'attorneys_fees',
  'attorney_gross_proceeds',
  'medical_health_care',
]);

/**
 * Corporate exemption applies to general services and rents. Legal fees
 * (§6045(f)) and medical/health care payments (1099-MISC Box 6) stay reportable.
 */
export function corpExemptionApplies(entityType: Form1099EntityType, category: Form1099PaymentCategory): boolean {
  return isCorporation(entityType) && !CORP_EXCEPTION_CATEGORIES.has(category);
}

function textHas(haystack: string, needles: readonly string[]): boolean {
  return needles.some((n) => haystack.includes(n));
}

function paypalGoodsRail(d: string): Form1099PaymentRail | null {
  if (!d.includes('paypal')) return null;
  return textHas(d, ['goods', 'g&s', 'g & s', 'purchase', 'merchant']) ? 'paypal_goods_services' : null;
}

function cardOrSquareRail(d: string): Form1099PaymentRail | null {
  if (d.includes('stripe')) return 'stripe_card';
  if (/\bsquare\b/.test(d) || d.includes('sq *') || d.includes('square inc')) return 'square';
  if (textHas(d, ['visa', 'mastercard', 'amex', 'credit card', 'debit card'])) return 'credit_card';
  return null;
}

function bankRail(d: string): Form1099PaymentRail | null {
  if (d.includes('ach')) return 'ach';
  if (d.includes('wire')) return 'wire';
  if (/\bcheck\b|\bcheque\b|\bchk\b/.test(d)) return 'check';
  if (d.includes('cash')) return 'cash';
  return null;
}

function railFromDescription(description: string): Form1099PaymentRail | null {
  const d = description.toLowerCase();
  return paypalGoodsRail(d) ?? cardOrSquareRail(d) ?? bankRail(d);
}

function isKnownRail(value: string): value is Form1099PaymentRail {
  return [
    'ach', 'check', 'wire', 'cash', 'credit_card', 'debit_card',
    'paypal_goods_services', 'stripe_card', 'square', 'third_party_network', 'other',
  ].includes(value);
}

/** Classifies a payment rail from an explicit rail name and/or a bank description. */
export function classifyPaymentRail(input: { readonly rail?: string; readonly description?: string }): Form1099PaymentRail {
  if (input.rail !== undefined && isKnownRail(input.rail)) return input.rail;
  if (input.description !== undefined) {
    const fromDesc = railFromDescription(input.description);
    if (fromDesc !== null) return fromDesc;
  }
  return 'other';
}

/** True when the rail is a card or third-party network reportable on Form 1099-K. */
export function is1099kPaymentRail(rail: Form1099PaymentRail): boolean {
  switch (rail) {
    case 'credit_card':
    case 'debit_card':
    case 'paypal_goods_services':
    case 'stripe_card':
    case 'square':
    case 'third_party_network':
      return true;
    default:
      return false;
  }
}

/** Splits payment lines into 1099-NEC/MISC eligible cents and §6050W excluded cents. */
export function partition1099Payments(payments: readonly Form1099PaymentLine[]): {
  readonly eligibleCents: bigint;
  readonly excluded6050wCardCents: bigint;
} {
  let eligibleCents = 0n;
  let excluded6050wCardCents = 0n;
  for (const payment of payments) {
    const amount = requireNonNegativeCents(payment.amountCents, 'payment amountCents');
    const rail = classifyPaymentRail({
      ...(payment.rail === undefined ? {} : { rail: payment.rail }),
      ...(payment.description === undefined ? {} : { description: payment.description }),
    });
    if (is1099kPaymentRail(rail)) excluded6050wCardCents += amount;
    else eligibleCents += amount;
  }
  return { eligibleCents, excluded6050wCardCents };
}

function formAndBox(taxYear: number, category: Form1099PaymentCategory): {
  form: Form1099FilingResult['form'];
  box: Form1099FilingResult['box'];
  thresholdCents: bigint;
} {
  if (category === 'attorney_gross_proceeds') {
    return { form: '1099-MISC', box: '10', thresholdCents: form1099MiscBox10ThresholdCents(taxYear) };
  }
  if (category === 'medical_health_care') {
    return { form: '1099-MISC', box: '6', thresholdCents: form1099MiscGeneralThresholdCents(taxYear) };
  }
  if (category === 'rents') {
    return { form: '1099-MISC', box: '1', thresholdCents: form1099MiscGeneralThresholdCents(taxYear) };
  }
  const box = taxYear >= TY_2026 ? '1a' : '1';
  return { form: '1099-NEC', box, thresholdCents: form1099NecThresholdCents(taxYear) };
}

/** 24% backup withholding on a reportable amount when the payee has no W-9. */
export function backupWithholdingCentsFor(eligibleCents: bigint, missingW9: boolean): bigint {
  if (!missingW9) return 0n;
  return (eligibleCents * BACKUP_WITHHOLDING_NUM) / BACKUP_WITHHOLDING_DEN;
}

function requireNonNegativeCents(value: bigint, label: string): bigint {
  assertCents(value, label);
  if (value < 0n) fail('INVALID_INPUT', `${label} must be non-negative`);
  return value;
}

/**
 * Classify one payee for 1099-NEC / 1099-MISC. Card/TPN amounts are excluded from
 * the eligible total so they are not double-counted with Form 1099-K.
 */
export function evaluate1099Filing(input: Form1099FilingInput): Form1099FilingResult {
  const taxYear = assertTaxYear(input.taxYear);
  const eligibleCents = requireNonNegativeCents(input.eligibleCents, 'eligibleCents');
  const excluded6050wCardCents = requireNonNegativeCents(input.excluded6050wCardCents ?? 0n, 'excluded6050wCardCents');
  const mapped = formAndBox(taxYear, input.category);
  const corpExemptApplied = corpExemptionApplies(input.entityType, input.category);
  const reportable = !corpExemptApplied && eligibleCents >= mapped.thresholdCents;
  const missingW9Flag = reportable && input.w9OnFile !== true;
  const backupWithholdingCents = backupWithholdingCentsFor(eligibleCents, missingW9Flag);
  return {
    taxYear,
    entityType: input.entityType,
    category: input.category,
    form: mapped.form,
    box: mapped.box,
    thresholdCents: mapped.thresholdCents,
    eligibleCents,
    excluded6050wCardCents,
    reportedAmountCents: reportable ? eligibleCents : 0n,
    corpExemptApplied,
    reportable,
    missingW9Flag,
    backupWithholdingCents,
  };
}

/** Input for year-aware 1099 evaluation from individual payment rails. */
export interface Form1099PaymentsInput {
  readonly taxYear: number;
  readonly entityType: Form1099EntityType;
  readonly category: Form1099PaymentCategory;
  readonly payments: readonly Form1099PaymentLine[];
  readonly w9OnFile?: boolean;
}

/**
 * Aggregates payment rails, drops §6050W card/TPN amounts, then classifies the
 * remaining eligible total for the tax year.
 */
export function evaluate1099FromPayments(input: Form1099PaymentsInput): Form1099FilingResult {
  const parts = partition1099Payments(input.payments);
  return evaluate1099Filing({
    taxYear: input.taxYear,
    entityType: input.entityType,
    category: input.category,
    eligibleCents: parts.eligibleCents,
    excluded6050wCardCents: parts.excluded6050wCardCents,
    ...(input.w9OnFile === undefined ? {} : { w9OnFile: input.w9OnFile }),
  });
}
