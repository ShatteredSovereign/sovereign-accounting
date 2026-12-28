/**
 * Credit-card feed sign handling. Named card layouts already store purchases as
 * negative (money out). Generic CSV and PDF feeds use either convention:
 * charges negative (Chase-style) or charges positive (Amex-style).
 * Ledger amounts are debit-positive, so a liability charge must credit the card.
 */
import type { AccountClass } from '../core/events.ts';

const NORMALIZED_CARD_PROFILES = new Set([
  'chase-card',
  'bofa-card',
  'capital-one-card',
  'chase-ink',
  'umpqua-visa',
  'generic-card',
  'ofx',
]);

const PAYMENT_WORDS = /\b(payment|autopay|auto pay|thank you|credit|refund|return|reversal)\b/i;
const CHARGE_TYPES = new Set(['charge', 'purchase', 'debit', 'sale', 'withdrawal']);
const PAYMENT_TYPES = new Set(['payment', 'credit', 'refund', 'return', 'reversal']);

/** Explicit override, or auto-detect from the feed. */
export type CardSignOption = 'auto' | 'charge-negative' | 'charge-positive';
/** Resolved feed convention: which sign a purchase carries in the source file. */
export type ResolvedCardSign = 'charge-negative' | 'charge-positive';

/** One row inspected when detecting a card feed's sign convention. */
export interface CardSignRow {
  readonly amountCents: bigint;
  readonly description: string;
  readonly typeText?: string;
}

/**
 * Reads an explicit statement sign-convention line, such as Umpqua's
 * "Negative (-) = Purchase/Charge; Positive (+) = Payment/Refund Credit"
 * or Chase's "Positive = Charge; Negative = Payment".
 */
export function explicitCardSignFromText(text: string): ResolvedCardSign | null {
  const lower = text.toLowerCase();
  if (signPair(lower, 'negative', ['purchase', 'charge']) && signPair(lower, 'positive', ['payment', 'refund', 'credit'])) {
    return 'charge-negative';
  }
  if (signPair(lower, 'positive', ['purchase', 'charge']) && signPair(lower, 'negative', ['payment', 'refund', 'credit'])) {
    return 'charge-positive';
  }
  return null;
}

function signPair(lower: string, sign: string, words: readonly string[]): boolean {
  const at = lower.indexOf(sign);
  if (at < 0) return false;
  const window = lower.slice(at, at + 48);
  return words.some((w) => window.includes(w));
}

/** Parses `--card-sign`. Unknown values throw a short message for the CLI. */
export function parseCardSignOption(raw: string | undefined): CardSignOption {
  if (raw === undefined || raw === '' || raw === 'auto') return 'auto';
  if (raw === 'charge-negative' || raw === 'negative') return 'charge-negative';
  if (raw === 'charge-positive' || raw === 'positive') return 'charge-positive';
  throw new Error('--card-sign must be auto, charge-negative, or charge-positive');
}

function typeKey(row: CardSignRow): string {
  return (row.typeText ?? '').trim().toLowerCase();
}

function isPaymentLike(row: CardSignRow): boolean {
  const type = typeKey(row);
  if (PAYMENT_TYPES.has(type)) return true;
  if (CHARGE_TYPES.has(type)) return false;
  return PAYMENT_WORDS.test(row.description);
}

function countChargeTypeSigns(rows: readonly CardSignRow[]): { pos: number; neg: number } {
  let pos = 0;
  let neg = 0;
  for (const row of rows) {
    if (!CHARGE_TYPES.has(typeKey(row)) || row.amountCents === 0n) continue;
    if (row.amountCents > 0n) pos += 1;
    else neg += 1;
  }
  return { pos, neg };
}

function voteFromTypes(rows: readonly CardSignRow[]): ResolvedCardSign | null {
  const { pos, neg } = countChargeTypeSigns(rows);
  if (pos === neg) return null;
  return pos > neg ? 'charge-positive' : 'charge-negative';
}

function majoritySign(rows: readonly CardSignRow[]): ResolvedCardSign | null {
  let positive = 0;
  let negative = 0;
  for (const row of rows) {
    if (row.amountCents > 0n) positive += 1;
    else if (row.amountCents < 0n) negative += 1;
  }
  if (positive === negative) return null;
  return positive > negative ? 'charge-positive' : 'charge-negative';
}

function paymentSignVote(rows: readonly CardSignRow[]): ResolvedCardSign | null {
  const payments = rows.filter(isPaymentLike);
  let positive = 0;
  let negative = 0;
  for (const row of payments) {
    if (row.amountCents > 0n) positive += 1;
    else if (row.amountCents < 0n) negative += 1;
  }
  if (positive === negative) return null;
  // Payments positive means charges are negative, and the reverse.
  return positive > negative ? 'charge-negative' : 'charge-positive';
}

/** True when a generic/feed file lists more charges as positive amounts than negatives. */
export function cardFeedUsesChargePositiveConvention(
  rows: readonly { readonly amountCents: bigint }[],
): boolean {
  let positive = 0;
  let negative = 0;
  for (const row of rows) {
    if (row.amountCents > 0n) positive += 1;
    else if (row.amountCents < 0n) negative += 1;
  }
  return positive > negative;
}

/**
 * Detects whether purchases are negative or positive. Type-column votes win,
 * then purchase-row majority, then payment-row signs, then the previous
 * generic-liability default (charges positive).
 */
export function detectCardSignConvention(
  rows: readonly CardSignRow[],
  override: CardSignOption = 'auto',
): ResolvedCardSign {
  if (override !== 'auto') return override;
  const purchases = rows.filter((r) => !isPaymentLike(r));
  return voteFromTypes(rows)
    ?? majoritySign(purchases)
    ?? paymentSignVote(rows)
    ?? majoritySign(rows)
    ?? 'charge-positive';
}

/**
 * Convert a parsed statement amount into the debit-positive ledger amount for the
 * bank or card account. Asset accounts keep money-in positive. Named card layouts
 * and OFX keep their already-normalized signs. A generic liability feed is
 * normalised so a charge credits the card and a payment or refund debits it.
 */
export function ledgerAmountForIntakeAccount(
  amountCents: bigint,
  accountClass: AccountClass,
  profile: string,
  convention: ResolvedCardSign = 'charge-positive',
): bigint {
  if (accountClass !== 'L') return amountCents;
  if (NORMALIZED_CARD_PROFILES.has(profile)) return amountCents;
  return convention === 'charge-positive' ? -amountCents : amountCents;
}

/** Named card, PDF, and OFX profiles already store purchases as negative amounts. */
export function cardProfileKeepsParsedSigns(profile: string, override: CardSignOption): boolean {
  return override === 'auto' && NORMALIZED_CARD_PROFILES.has(profile);
}
