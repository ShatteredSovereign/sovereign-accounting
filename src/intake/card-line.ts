/**
 * Linear scanners for credit-card statement lines. Dates, amounts, and CR
 * suffixes are read without backtracking regular expressions.
 */
import { parseBankAmount } from './bank-csv/amount.ts';
import { parseBankDate } from './bank-csv/dates.ts';

const ISO_DATE_LEN = 10;
const DATE_TOKEN = String.raw`(\d{1,2}\/\d{1,2}\/\d{2,4}|\d{4}-\d{2}-\d{2})`;
const CLOSING_DATE = new RegExp(String.raw`(?:statement closing date|(?<!opening/)closing date|period ending)[:\s]+${DATE_TOKEN}`, 'i');
const STATEMENT_DATE = new RegExp(String.raw`statement date[:\s]+${DATE_TOKEN}`, 'i');
const PERIOD_RANGE = new RegExp(String.raw`${DATE_TOKEN}\s*(?:[-–]|to|through)\s*${DATE_TOKEN}`, 'i');

/** Tokens recovered from one card-statement line. */
export interface CardLineBits {
  readonly txnRaw: string;
  readonly postRaw: string;
  readonly description: string;
  readonly amountRaw: string;
  readonly issuerRef: string | null;
}

function isDigit(ch: string): boolean {
  return ch >= '0' && ch <= '9';
}

function isSpace(ch: string): boolean {
  return ch === ' ' || ch === '\t' || ch === '\f' || ch === '\v';
}

/** Advances past spaces and tabs. */
export function skipSpaces(s: string, start: number): number {
  let i = start;
  while (i < s.length && isSpace(s[i] ?? '')) i += 1;
  return i;
}

function trimEndSpaces(s: string): string {
  let end = s.length;
  while (end > 0 && isSpace(s[end - 1] ?? '')) end -= 1;
  return s.slice(0, end);
}

/** Reads up to `max` digits starting at `start`. */
export function readDigitRun(s: string, start: number, max: number): number {
  let i = start;
  while (i < s.length && i - start < max && isDigit(s[i] ?? '')) i += 1;
  return i;
}

function readIsoDate(s: string, start: number): { value: string; next: number } | null {
  if (start + ISO_DATE_LEN > s.length) return null;
  const slice = s.slice(start, start + ISO_DATE_LEN);
  if (slice[4] !== '-' || slice[7] !== '-') return null;
  for (const idx of [0, 1, 2, 3, 5, 6, 8, 9]) {
    if (!isDigit(slice[idx] ?? '')) return null;
  }
  return { value: slice, next: start + ISO_DATE_LEN };
}

function readUsDate(s: string, start: number): { value: string; next: number } | null {
  const monthEnd = readDigitRun(s, start, 2);
  if (monthEnd === start || s[monthEnd] !== '/') return null;
  const dayStart = monthEnd + 1;
  const dayEnd = readDigitRun(s, dayStart, 2);
  if (dayEnd === dayStart) return null;
  if (s[dayEnd] !== '/') return { value: s.slice(start, dayEnd), next: dayEnd };
  const yearStart = dayEnd + 1;
  const yearEnd = readDigitRun(s, yearStart, 4);
  const yearLen = yearEnd - yearStart;
  if (yearLen !== 2 && yearLen !== 4) return null;
  return { value: s.slice(start, yearEnd), next: yearEnd };
}

/** Reads an ISO or US date token at `start`. */
export function readDateToken(s: string, start: number): { value: string; next: number } | null {
  return readIsoDate(s, start) ?? readUsDate(s, start);
}

function isCompleteIso(s: string): boolean {
  return readIsoDate(s, 0)?.next === s.length;
}

function usPartCount(s: string): number {
  return s.split('/').length;
}

function isCompleteUsDate(s: string): boolean {
  return readUsDate(s, 0)?.next === s.length;
}

/** True when `value` is a complete YYYY-MM-DD token. */
export function isoDateOk(value: string): boolean {
  return value.length === ISO_DATE_LEN && readIsoDate(value, 0)?.next === ISO_DATE_LEN;
}

function parseLooseDate(raw: string, fallbackYear: number | null): string | null {
  const s = raw.trim();
  try {
    if (isCompleteIso(s) || (isCompleteUsDate(s) && usPartCount(s) === 3)) return parseBankDate(s, 'mdy');
    if (!isCompleteUsDate(s) || usPartCount(s) !== 2 || fallbackYear === null) return null;
    return parseBankDate(`${s}/${String(fallbackYear)}`, 'mdy');
  } catch {
    // intentional-fallback: an unreadable date is reported as a row error, never guessed
    return null;
  }
}

function hasExplicitYear(raw: string): boolean {
  const s = raw.trim();
  return isCompleteIso(s) || (isCompleteUsDate(s) && usPartCount(s) === 3);
}

/** Assigns a year to MM/DD rows using the statement closing date. */
export function inferYearlessDate(raw: string, closingDate: string | null): string | null {
  const dated = parseLooseDate(raw, closingDate === null ? null : Number(closingDate.slice(0, 4)));
  if (dated === null || closingDate === null || hasExplicitYear(raw)) return dated;
  const closeMonth = Number(closingDate.slice(5, 7));
  const txnMonth = Number(dated.slice(5, 7));
  if (txnMonth <= closeMonth) return dated;
  return `${String(Number(closingDate.slice(0, 4)) - 1)}${dated.slice(4)}`;
}

/** Reads the statement closing date used to assign years to MM/DD rows. */
export function findStatementClosingDate(text: string): string | null {
  const range = PERIOD_RANGE.exec(text);
  if (range?.[2] !== undefined) return parseLooseDate(range[2], null);
  const named = CLOSING_DATE.exec(text);
  if (named?.[1] !== undefined) return parseLooseDate(named[1], null);
  const statement = STATEMENT_DATE.exec(text);
  if (statement?.[1] !== undefined) return parseLooseDate(statement[1], null);
  return null;
}

/** Strips a trailing CR credit marker without a backtracking regex. */
export function stripCreditSuffix(raw: string): { core: string; credit: boolean } {
  const trimmed = trimEndSpaces(raw);
  if (trimmed.length < 2) return { core: trimmed, credit: false };
  if (trimmed.slice(-2).toLowerCase() !== 'cr') return { core: trimmed, credit: false };
  return { core: trimEndSpaces(trimmed.slice(0, -2)), credit: true };
}

/** Parses a card amount token, including a trailing CR credit marker. */
export function parseAmountToken(raw: string): bigint | null {
  const stripped = stripCreditSuffix(raw);
  try {
    const cents = parseBankAmount(stripped.core);
    if (cents === null) return null;
    return stripped.credit ? (cents < 0n ? -cents : cents) : cents;
  } catch {
    // intentional-fallback: an unreadable amount is reported as a row error, never guessed
    return null;
  }
}

function moneyMarker(core: string): boolean {
  return core.includes('.') || core.includes('$') || core.includes(',') || core.includes('(') || core.startsWith('-');
}

function looksLikeMoneyToken(token: string): boolean {
  return parseAmountToken(token) !== null && moneyMarker(stripCreditSuffix(token).core);
}

function trailingTokens(s: string): string[] {
  return s.split(/\s+/u).filter((t) => t !== '');
}

function lastAmountIndex(tokens: readonly string[]): number {
  let i = tokens.length - 1;
  while (i >= 0 && parseAmountToken(tokens[i] ?? '') === null) i -= 1;
  return i;
}

function pickAmountIndex(tokens: readonly string[]): number {
  const i = lastAmountIndex(tokens);
  if (i <= 0) return i;
  const lastMoney = looksLikeMoneyToken(tokens[i] ?? '');
  const prevMoney = looksLikeMoneyToken(tokens[i - 1] ?? '');
  return lastMoney && prevMoney ? i - 1 : i;
}

function findAmountStart(s: string): number {
  const tokens = trailingTokens(s);
  const i = pickAmountIndex(tokens);
  return i < 0 ? -1 : s.lastIndexOf(tokens[i] ?? '');
}

function takeDate(line: string, start: number): { value: string; next: number } | null {
  const token = readDateToken(line, start);
  if (token === null) return null;
  const after = skipSpaces(line, token.next);
  if (after === token.next) return null;
  return { value: token.value, next: after };
}

function splitDescriptionAmount(rest: string): { description: string; amountRaw: string } | null {
  const trimmed = trimEndSpaces(rest);
  const cr = stripCreditSuffix(trimmed);
  const amountAt = findAmountStart(cr.core);
  if (amountAt <= 0) return null;
  const description = cr.core.slice(0, amountAt).trim();
  if (description === '') return null;
  const tokens = trailingTokens(cr.core.slice(amountAt));
  const amountCore = tokens[0] ?? '';
  if (parseAmountToken(amountCore) === null) return null;
  return { description, amountRaw: cr.credit ? `${amountCore} CR` : amountCore };
}

function isTxnIdChar(ch: string): boolean {
  return (ch >= 'A' && ch <= 'Z') || (ch >= 'a' && ch <= 'z') || (ch >= '0' && ch <= '9') || ch === '-' || ch === '_';
}

function stripDashPrefix(line: string): string {
  let i = 0;
  while (i < line.length && (line[i] === '-' || line[i] === '–' || line[i] === '=')) i += 1;
  return i === 0 ? line : line.slice(i).trim();
}

function looksLikeDateId(token: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/u.test(token) || /^\d{1,2}-\d{1,2}(?:-\d{2,4})?$/u.test(token);
}

function chaseInkId(upper: string): boolean {
  return upper.length >= 6 && upper.startsWith('CI') && upper[2] !== undefined && upper[2] >= '0' && upper[2] <= '9';
}

function issuerPrefixOk(token: string): boolean {
  const upper = token.toUpperCase();
  if (upper.startsWith('VIS-') || upper.startsWith('CIPAY-') || chaseInkId(upper)) return true;
  return token.length >= 4 && /[0-9]/.test(token) && /[-_]/.test(token);
}

/** Reads a leading issuer transaction id such as VIS-0162, CI25-0143, CIPAY-202511, or a dated statement id. */
export function readIssuerTxnId(line: string): { readonly id: string; readonly rest: string } | null {
  const trimmed = stripDashPrefix(line.trim());
  if (trimmed === '') return null;
  let i = 0;
  while (i < trimmed.length && isTxnIdChar(trimmed[i] ?? '')) i += 1;
  if (i < 4) return null;
  const token = trimmed.slice(0, i);
  if (looksLikeDateId(token)) return null;
  if ((!token.includes('-') && !token.includes('_')) || !issuerPrefixOk(token)) return null;
  const rest = trimmed.slice(i).trim();
  if (rest !== '' && readDateToken(rest, 0) === null) return null;
  return { id: token, rest };
}

/** Matches one card line into dates, description, and amount, or null. */
export function matchCardLine(line: string): CardLineBits | null {
  const lead = readIssuerTxnId(line);
  const body = lead === null ? stripDashPrefix(line.trim()) : lead.rest;
  if (body === '') return null;
  const first = takeDate(body, 0);
  if (first === null) return null;
  const second = takeDate(body, first.next);
  const restStart = second === null ? first.next : second.next;
  const split = splitDescriptionAmount(body.slice(restStart));
  if (split === null) return null;
  return {
    txnRaw: first.value,
    postRaw: second === null ? first.value : second.value,
    description: split.description,
    amountRaw: split.amountRaw,
    issuerRef: lead?.id ?? null,
  };
}

/** True when a line starts with a date token or issuer id and therefore looks like a transaction. */
export function looksLikeCardTxn(line: string): boolean {
  const lead = readIssuerTxnId(line);
  if (lead !== null) return lead.rest === '' || readDateToken(lead.rest, 0) !== null;
  return readDateToken(stripDashPrefix(line.trim()), 0) !== null;
}
