/**
 * Money is a bigint count of cents, signed: debit positive, credit negative.
 *
 * Why bigint and not number: a JS number silently loses whole cents above 2^53 and invites
 * 0.1 + 0.2 style drift. Every amount that enters the core goes through `parseMoney` (text from a
 * person or a file) or `assertCents` (a value from code), and both refuse anything that is not an
 * exact whole number of cents. Nothing is rounded silently.
 */
import { fail } from './errors.ts';

/** Largest absolute amount on one line: 10^15 cents, ten trillion dollars. It keeps SQLite's
 *  64-bit integers far from overflow even when thousands of lines are summed in SQL. */
export const MAX_ABS_CENTS = 1_000_000_000_000_000n;

// ASCII digits only on purpose: \d in a Unicode-aware regex would accept Arabic-Indic or
// full-width digits, which look like numbers to a reader but are a classic spoofing trick.
const GRAMMAR = /^(-)?(0|[1-9][0-9]{0,12})(?:\.([0-9]{1,2}))?$/;

/** Parse a plain decimal amount such as "1250", "1250.5" or "-0.07" into cents.
 *  Refuses: more than two decimals, exponents, thousands separators, currency signs, spaces,
 *  a leading plus, non-ASCII digits, and anything that is not a string. */
export function parseMoney(text: unknown): bigint {
  if (typeof text !== 'string') {
    fail('INVALID_INPUT', `amount must be text such as "125.00", got ${typeof text}`);
  }
  const m = GRAMMAR.exec(text);
  if (!m) {
    const hint = /^-?[0-9]+\.[0-9]{3,}$/.test(text) ? ' (more than two decimals; round it yourself first)' : '';
    fail('INVALID_INPUT', `not a valid amount: ${JSON.stringify(text)}${hint}`);
  }
  const whole = BigInt(m[2] ?? '0');
  const frac = BigInt((m[3] ?? '').padEnd(2, '0') || '0');
  const cents = whole * 100n + frac;
  return checkRange(m[1] === '-' ? -cents : cents);
}

/** Accept a value from code only if it is already a bigint number of cents in range. */
export function assertCents(value: unknown, label = 'amount'): bigint {
  if (typeof value !== 'bigint') {
    fail('INVALID_INPUT', `${label} must be a bigint number of cents, got ${typeof value}`);
  }
  return checkRange(value);
}

function checkRange(cents: bigint): bigint {
  if (cents > MAX_ABS_CENTS || cents < -MAX_ABS_CENTS) {
    fail('INVALID_INPUT', `amount is outside the supported range of plus or minus ${formatMoney(MAX_ABS_CENTS)}`);
  }
  return cents;
}

/** Cents as plain decimal text, e.g. -123456n -> "-1234.56". Set grouping for "-1,234.56". */
export function formatMoney(cents: bigint, options: { grouping?: boolean } = {}): string {
  const negative = cents < 0n;
  const abs = negative ? -cents : cents;
  let whole = (abs / 100n).toString();
  const frac = (abs % 100n).toString().padStart(2, '0');
  if (options.grouping === true) whole = whole.replace(/\B(?=([0-9]{3})+(?![0-9]))/g, ',');
  return `${negative ? '-' : ''}${whole}.${frac}`;
}

/** Sums an iterable of bigint cent values without overflow. */
export function sumCents(values: Iterable<bigint>): bigint {
  let total = 0n;
  for (const v of values) total += v;
  return total;
}
