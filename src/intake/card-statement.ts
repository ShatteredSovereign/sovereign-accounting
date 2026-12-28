/**
 * Credit-card statement line parser for Chase Ink, Umpqua Visa, and similar
 * issuer layouts. Preserves txn_date and post_date, assigns a deterministic
 * transaction_id, and uses integer cents only.
 */
import { cleanText } from './bank-csv/parse.ts';
import { reconstructCardTxnBlocks } from './card-blocks.ts';
import { detectCardSignConvention, explicitCardSignFromText, type CardSignOption } from './card-sign.ts';
import {
  findStatementClosingDate,
  inferYearlessDate,
  isoDateOk,
  looksLikeCardTxn,
  matchCardLine,
  parseAmountToken,
  readDigitRun,
  skipSpaces,
  stripCreditSuffix,
  type CardLineBits,
} from './card-line.ts';
import { statementContentHash, statementTransactionId } from './txn-id.ts';

const SKIP_LINE = /^(page\s+\d+|transaction date|trans(?:action)? date|post(?:ing)? date|account summary|new balance|minimum payment|credit limit|total(?:s)?(?:\s|$)|interest charged|fees charged)/i;
const PAYMENT_WORDS = /\b(payment|thank you|credit|refund|return|reversal)\b/i;
const MAX_CARD_ROWS = 20_000;

/** Issuer layout detected from statement text. */
export type CardStatementProfile = 'chase-ink' | 'umpqua-visa' | 'generic-card';

/** One credit-card line with both dates, signed cents, and a stable id. */
export interface CardStatementRow {
  readonly line: number;
  readonly page: number;
  readonly txnDate: string;
  readonly postDate: string;
  readonly description: string;
  readonly amountCents: bigint;
  readonly transactionId: string;
  readonly contentHash: string;
  readonly issuerRef: string | null;
}

/** Parsed credit-card statement ready for intake proposals. */
export interface CardStatement {
  readonly profile: CardStatementProfile;
  readonly label: string;
  readonly closingDate: string | null;
  readonly rows: readonly CardStatementRow[];
  readonly skipped: readonly { readonly line: number; readonly message: string }[];
  readonly errors: readonly { readonly line: number; readonly message: string }[];
}

export { findStatementClosingDate } from './card-line.ts';

function chaseInkFromText(lower: string): boolean {
  if (lower.includes('chase ink')) return true;
  if (lower.includes('chase') && lower.includes('ink')) return true;
  return lower.includes('chase') && (lower.includes('visa') || lower.includes('credit card'));
}

/** Detects Chase Ink, Umpqua Visa, or a generic card layout from statement text. */
export function detectCardStatementProfile(text: string): CardStatementProfile {
  const lower = text.toLowerCase();
  if (lower.includes('umpqua')) return 'umpqua-visa';
  if (chaseInkFromText(lower)) return 'chase-ink';
  return 'generic-card';
}

function profileLabel(profile: CardStatementProfile): string {
  if (profile === 'chase-ink') return 'Chase Ink credit card PDF';
  if (profile === 'umpqua-visa') return 'Umpqua Visa credit card PDF';
  return 'Generic credit card PDF';
}

function rawCardAmount(parsed: bigint, rawAmount: string): bigint {
  const creditMark = stripCreditSuffix(rawAmount).credit || rawAmount.includes('(');
  if (creditMark) return parsed < 0n ? -parsed : parsed;
  return parsed;
}

function normalizeCardAmount(
  amountCents: bigint,
  description: string,
  convention: 'charge-negative' | 'charge-positive',
): bigint {
  const signed = convention === 'charge-positive' ? -amountCents : amountCents;
  if (PAYMENT_WORDS.test(description) && signed < 0n) return -signed;
  return signed;
}

/** Fields that identify one statement row. */
export interface CardIdentityInput {
  readonly issuerRef: string | null;
  readonly txnDate: string;
  readonly postDate: string;
  readonly description: string;
  readonly amountCents: bigint;
}

/** Content hash used when the issuer did not print a transaction id. */
export function cardContentHash(input: CardIdentityInput): string {
  if (!isoDateOk(input.txnDate) || !isoDateOk(input.postDate)) return '';
  return statementContentHash(input.txnDate, input.postDate, input.description, input.amountCents);
}

/** Deterministic transaction id: issuer reference when present, otherwise the content hash. */
export function cardTransactionId(input: CardIdentityInput): string {
  if (!isoDateOk(input.txnDate) || !isoDateOk(input.postDate)) return '';
  return statementTransactionId({
    issuerRef: input.issuerRef,
    txnDate: input.txnDate,
    postDate: input.postDate,
    description: input.description,
    amountCents: input.amountCents,
  });
}

function issuerRefFromDescription(description: string): { description: string; issuerRef: string | null } {
  const m = /\b(?:ref(?:erence)?|txn|id)[:#\s-]*([A-Z0-9-]{6,})\b/i.exec(description);
  if (m?.[1] === undefined) return { description, issuerRef: null };
  return { description: cleanText(description.replace(m[0], ' ')), issuerRef: m[1] };
}

function pageMarker(line: string): number | null {
  const trimmed = line.trim();
  if (!trimmed.toLowerCase().startsWith('page')) return null;
  const rest = trimmed.slice(4);
  const digitsAt = skipSpaces(rest, 0);
  if (digitsAt === 0 || digitsAt >= rest.length) return null;
  const end = readDigitRun(rest, digitsAt, 6);
  if (end === digitsAt) return null;
  return Number(rest.slice(digitsAt, end));
}

function pageOfLine(lines: readonly string[], index: number): number {
  let page = 1;
  for (let i = 0; i <= index; i += 1) {
    const line = lines[i] ?? '';
    const marked = pageMarker(line);
    if (marked !== null) page = marked;
    if (line.includes('\f')) page += 1;
  }
  return page;
}

function buildRow(
  bits: CardLineBits,
  line: number,
  page: number,
  closingDate: string | null,
): CardStatementRow | { error: string } {
  const txnDate = inferYearlessDate(bits.txnRaw, closingDate);
  const postDate = inferYearlessDate(bits.postRaw, closingDate);
  if (txnDate === null || postDate === null) return { error: 'unreadable transaction or post date' };
  const parsed = parseAmountToken(bits.amountRaw);
  if (parsed === null) return { error: 'unreadable amount' };
  const cleaned = issuerRefFromDescription(cleanText(bits.description));
  if (cleaned.description === '') return { error: 'missing description' };
  const amountCents = rawCardAmount(parsed, bits.amountRaw);
  if (amountCents === 0n) return { error: 'zero amount' };
  return {
    line, page, txnDate, postDate, description: cleaned.description, amountCents,
    transactionId: '',
    contentHash: '',
    issuerRef: bits.issuerRef ?? cleaned.issuerRef,
  };
}

function finalizeRow(row: CardStatementRow, convention: 'charge-negative' | 'charge-positive'): CardStatementRow {
  const amountCents = normalizeCardAmount(row.amountCents, row.description, convention);
  const identity = {
    issuerRef: row.issuerRef, txnDate: row.txnDate, postDate: row.postDate, description: row.description, amountCents,
  };
  return {
    ...row,
    amountCents,
    transactionId: cardTransactionId(identity),
    contentHash: cardContentHash(identity),
  };
}

interface ParseAcc {
  readonly closingDate: string | null;
  readonly rows: CardStatementRow[];
  readonly skipped: { line: number; message: string }[];
  readonly errors: { line: number; message: string }[];
}

function recordUnmatched(acc: ParseAcc, raw: string, lineNo: number): void {
  if (looksLikeCardTxn(raw)) acc.errors.push({ line: lineNo, message: 'unreadable card transaction line' });
}

function collectParsedLine(acc: ParseAcc, raw: string, lineNo: number, page: number): void {
  if (raw === '') return;
  if (SKIP_LINE.test(raw)) {
    acc.skipped.push({ line: lineNo, message: 'header or summary line' });
    return;
  }
  const bits = matchCardLine(raw);
  if (bits === null) {
    recordUnmatched(acc, raw, lineNo);
    return;
  }
  const built = buildRow(bits, lineNo, page, acc.closingDate);
  if ('error' in built) {
    acc.errors.push({ line: lineNo, message: built.error });
    return;
  }
  acc.rows.push(built);
  if (acc.rows.length > MAX_CARD_ROWS) acc.errors.push({ line: lineNo, message: `more than ${String(MAX_CARD_ROWS)} card rows` });
}

/**
 * Parses credit-card statement text into rows. A line that looks like a
 * transaction but cannot be read is an error; one error means the caller
 * should propose nothing from the file.
 */
export function parseCardStatementText(text: string, cardSign: CardSignOption = 'auto'): CardStatement {
  const reconstructed = reconstructCardTxnBlocks(text);
  const profile = detectCardStatementProfile(reconstructed);
  const acc: ParseAcc = {
    closingDate: findStatementClosingDate(reconstructed), rows: [], skipped: [], errors: [],
  };
  const lines = reconstructed.split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const raw = (lines[i] ?? '').replaceAll('\f', '').trim();
    collectParsedLine(acc, raw, i + 1, pageOfLine(lines, i));
    if (acc.rows.length > MAX_CARD_ROWS) break;
  }
  const convention = cardSign !== 'auto'
    ? cardSign
    : (explicitCardSignFromText(reconstructed)
      ?? detectCardSignConvention(
        acc.rows.map((r) => ({ amountCents: r.amountCents, description: r.description })),
        cardSign,
      ));
  const rows = acc.rows.map((r) => finalizeRow(r, convention));
  return { profile, label: profileLabel(profile), closingDate: acc.closingDate, rows, skipped: acc.skipped, errors: acc.errors };
}

interface StitchState {
  readonly out: string[];
  buf: string[];
}

function isDateOnlyLine(line: string): boolean {
  return matchCardLine(line) === null && looksLikeCardTxn(line);
}

function flushStitch(st: StitchState): void {
  for (const part of st.buf) st.out.push(part);
  st.buf = [];
}

function startStitch(st: StitchState, line: string, trimmed: string): void {
  if (isDateOnlyLine(trimmed)) st.buf.push(trimmed);
  else st.out.push(line);
}

function continueStitch(st: StitchState, trimmed: string): void {
  st.buf.push(trimmed);
  const joined = st.buf.join(' ');
  if (matchCardLine(joined) !== null) {
    st.out.push(joined);
    st.buf = [];
    return;
  }
  if (st.buf.length >= 8) flushStitch(st);
}

function absorbStitchLine(st: StitchState, line: string): void {
  const trimmed = line.replaceAll('\f', '').trim();
  if (trimmed === '') {
    flushStitch(st);
    st.out.push(line);
    return;
  }
  if (st.buf.length === 0) startStitch(st, line, trimmed);
  else continueStitch(st, trimmed);
}

/**
 * Joins PDF extractors that emit one column per line back into dated
 * transaction lines. Complete lines are left unchanged.
 */
export function stitchFragmentedCardText(text: string): string {
  const reconstructed = reconstructCardTxnBlocks(text);
  const st: StitchState = { out: [], buf: [] };
  for (const line of reconstructed.split(/\r?\n/)) absorbStitchLine(st, line);
  flushStitch(st);
  return st.out.join('\n');
}

const NON_CARD_MARKERS = [
  'section 1256', 'form 6781', 'brokerage', 'reimbursement schedule', 'bill of sale',
  'amortization', 'term loan', 'tax notice', 'cp261', 'payroll summary',
  'irs', 'loans', ' loan',
] as const;

function hasAnyMarker(lower: string, markers: readonly string[]): boolean {
  return markers.some((m) => lower.includes(m));
}

function looksLikeLoanOrSaleDoc(lower: string): boolean {
  return hasAnyMarker(lower, NON_CARD_MARKERS) || lower.startsWith('loan');
}

const CARD_ISSUERS = [
  'credit card', 'visa', 'mastercard', 'american express', 'amex', 'discover', 'chase ink',
] as const;

function hasCardIssuer(lower: string): boolean {
  if (hasAnyMarker(lower, CARD_ISSUERS)) return true;
  return lower.includes('chase') && lower.includes('ink');
}

function hasCardStatementMarker(lower: string): boolean {
  const markers = [
    'statement', 'billing', 'charge', 'balance', 'closing date', 'opening/closing',
    'credit limit', 'minimum payment', 'previous balance', 'new balance', 'payments',
  ];
  return markers.some((m) => lower.includes(m));
}

/** True when extracted PDF text looks like a credit-card statement rather than a receipt. */
export function looksLikeCardStatement(text: string): boolean {
  const lower = text.toLowerCase();
  if (looksLikeLoanOrSaleDoc(lower)) return false;
  return hasCardIssuer(lower) && hasCardStatementMarker(lower);
}
