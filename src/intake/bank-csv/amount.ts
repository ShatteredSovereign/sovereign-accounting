/**
 * Bank-export amounts to exact integer cents.
 *
 * Banks write money in more ways than the core's strict parseMoney accepts: "$1,234.56",
 * "(45.00)", "-$45.00", "$-45.00", "45.00-", "+12", "1234.5". This module reduces each of those to
 * the core grammar with string operations only, then lets parseMoney do the conversion and range
 * check, so there is exactly one place that turns text into cents and no float touches an amount.
 * Anything it is not sure about (three decimals, European "1.234,56", two signs, stray letters,
 * misplaced thousands separators) is refused, never rounded or guessed.
 */
import { fail } from '../../core/errors.ts';
import { parseMoney } from '../../core/money.ts';

const BODY = /^(?:[0-9]{1,3}(?:,[0-9]{3})+|[0-9]+)(?:\.[0-9]{1,2})?$|^\.[0-9]{1,2}$/;

interface AmountState {
  s: string;
  signs: number;
  negative: boolean;
}

function take(st: AmountState, minus: boolean, rest: string): void {
  st.signs++;
  st.negative = minus;
  st.s = rest.trim();
}

function stripLeadingSign(st: AmountState): void {
  if (/^[-+]/.test(st.s)) take(st, st.s.startsWith('-'), st.s.slice(1));
}

function stripSignsAndCurrency(st: AmountState): void {
  if (st.s.startsWith('(') && st.s.endsWith(')')) take(st, true, st.s.slice(1, -1));
  stripLeadingSign(st);
  if (st.s.startsWith('$')) st.s = st.s.slice(1).trim();
  stripLeadingSign(st);
  if (st.s.endsWith('-')) take(st, true, st.s.slice(0, -1));
}

function toCents(normalized: string): bigint {
  const plain = (normalized.startsWith('.') ? '0' + normalized : normalized).replaceAll(',', '');
  const dot = plain.indexOf('.');
  const whole = dot < 0 ? plain : plain.slice(0, dot);
  return parseMoney(String(BigInt(whole)) + (dot < 0 ? '' : plain.slice(dot)));
}

/** Parse one amount cell. Returns null for an empty cell; throws INVALID_INPUT for anything unclear. */
export function parseBankAmount(cell: string): bigint | null {
  const st: AmountState = { s: cell.trim(), signs: 0, negative: false };
  if (st.s === '') return null;
  stripSignsAndCurrency(st);
  if (st.signs > 1 || !BODY.test(st.s)) {
    return fail('INVALID_INPUT', 'not an amount this reader is sure about: ' + JSON.stringify(cell));
  }
  const cents = toCents(st.s);
  return st.negative ? -cents : cents;
}
