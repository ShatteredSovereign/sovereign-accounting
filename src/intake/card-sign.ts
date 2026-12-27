/**
 * Credit-card feed sign handling. Named card layouts already store purchases as
 * negative (money out). Generic CSV feeds often list charges as positive.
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
 * Convert a parsed statement amount into the debit-positive ledger amount for the
 * bank or card account. Asset accounts keep money-in positive. Named card layouts
 * and OFX keep their already-normalized signs. A generic liability feed treats a
 * positive amount as a charge (credit the card) and a negative amount as a
 * payment or refund (debit the card).
 */
export function ledgerAmountForIntakeAccount(
  amountCents: bigint,
  accountClass: AccountClass,
  profile: string,
): bigint {
  if (accountClass !== 'L') return amountCents;
  if (NORMALIZED_CARD_PROFILES.has(profile)) return amountCents;
  return -amountCents;
}
