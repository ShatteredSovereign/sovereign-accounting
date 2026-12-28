/**
 * Bank-export dates to ISO 8601 (YYYY-MM-DD).
 *
 * US banks write month/day/year, others day/month/year, and some ISO. "03/04/2025" is either
 * March 4 or April 3, so the order is a property of the whole file, not of one cell: it is decided
 * by inferDateOrder from every date in the file, and when no date settles it (every day is 12 or
 * less) the US order is assumed and the result says so, so the reviewer is told. Two-digit years
 * are read as 20YY. Every result is checked against the real calendar.
 */
import { fail } from '../../core/errors.ts';
import { isoDate } from '../../core/validate.ts';

/** Order of the parts in a numeric date: month/day/year, day/month/year, or year/month/day. */
export type DateOrder = 'mdy' | 'dmy' | 'ymd';
/** Every supported date order, in the order they are tried. */
export const DATE_ORDERS: readonly DateOrder[] = ['mdy', 'dmy', 'ymd'];

const YMD = /^([0-9]{4})[-/.]([0-9]{1,2})[-/.]([0-9]{1,2})$/;
const XYZ = /^([0-9]{1,2})[-/.]([0-9]{1,2})[-/.]([0-9]{2}|[0-9]{4})$/;
const ISO_DATE_PREFIX = /^([0-9]{4}-[0-9]{2}-[0-9]{2})(?:[T ].*)?$/;

/** ISO dates may carry a time suffix; the calendar day is the prefix. */
export function isoDatePrefix(cell: string): string {
  const s = cell.trim();
  return ISO_DATE_PREFIX.exec(s)?.[1] ?? s;
}

/** Parse one date cell in the given order to YYYY-MM-DD. ISO dates are accepted in any order. Throws SaError INVALID_INPUT for text that is not a date or not a real calendar date. */
const TWO_DIGIT_YEAR_LEN = 2;
const MAX_MONTH_NUMBER = 12;

function expandYear(raw: string | undefined): string {
  const y = raw ?? '';
  return y.length === TWO_DIGIT_YEAR_LEN ? '20' + y : y;
}

/** Parses a bank statement date cell in mdy, dmy, or ymd order to ISO YYYY-MM-DD. */
export function parseBankDate(cell: string, order: DateOrder): string {
  const s = isoDatePrefix(cell);
  const ymd = YMD.exec(s);
  if (ymd) return iso(ymd[1], ymd[2], ymd[3], cell);
  const m = XYZ.exec(s);
  if (!m || order === 'ymd') return fail('INVALID_INPUT', 'not a date this reader understands: ' + JSON.stringify(cell));
  const year = expandYear(m[3]);
  return order === 'mdy' ? iso(year, m[1], m[2], cell) : iso(year, m[2], m[1], cell);
}

function iso(y: string | undefined, mo: string | undefined, d: string | undefined, cell: string): string {
  const text = (y ?? '') + '-' + (mo ?? '').padStart(2, '0') + '-' + (d ?? '').padStart(2, '0');
  try {
    return isoDate(text);
  } catch {
    return fail('INVALID_INPUT', 'not a real calendar date: ' + JSON.stringify(cell));
  }
}

/** Decide the order for a whole file. Returns whether it had to be assumed. */
export function inferDateOrder(cells: readonly string[]): { order: DateOrder; assumed: boolean } {
  let firstOver12 = false;
  let secondOver12 = false;
  let slashed = 0;
  for (const c of cells) {
    const m = XYZ.exec(isoDatePrefix(c));
    if (!m) continue;
    slashed++;
    if (Number(m[1]) > MAX_MONTH_NUMBER) firstOver12 = true;
    if (Number(m[2]) > MAX_MONTH_NUMBER) secondOver12 = true;
  }
  if (slashed === 0) return { order: 'ymd', assumed: false };
  if (firstOver12 && secondOver12) fail('INVALID_INPUT', 'the dates mix day-first and month-first; pass --date-format');
  if (firstOver12) return { order: 'dmy', assumed: false };
  return { order: 'mdy', assumed: !secondOver12 };
}
