/**
 * Credit-card statement line parser for Chase Ink, Umpqua Visa, and similar
 * issuer layouts. Preserves txn_date and post_date, assigns a deterministic
 * transaction_id, and uses integer cents only.
 */
import { parseBankAmount } from './bank-csv/amount.ts';
import { parseBankDate } from './bank-csv/dates.ts';
import { cleanText } from './bank-csv/parse.ts';
import { statementContentHash, statementTransactionId } from './txn-id.ts';

const DATE_TOKEN = String.raw`(?:\d{4}-\d{2}-\d{2}|\d{1,2}/\d{1,2}(?:/\d{2,4})?)`;
const AMOUNT_TOKEN = String.raw`(?:-?\$?\d{1,3}(?:,\d{3})*(?:\.\d{2})|-?\$?\d+(?:\.\d{2})|\(\$?\d{1,3}(?:,\d{3})*(?:\.\d{2})\)|\$?\d{1,3}(?:,\d{3})*(?:\.\d{2})-|\d+\.\d{2}\s*CR)`;
const TWO_DATE_ROW = new RegExp(
  `^(${DATE_TOKEN})\\s+(${DATE_TOKEN})\\s+(.+?)\\s+(${AMOUNT_TOKEN})\\s*$`,
  'i',
);
const ONE_DATE_ROW = new RegExp(
  `^(${DATE_TOKEN})\\s+(.+?)\\s+(${AMOUNT_TOKEN})\\s*$`,
  'i',
);
const SKIP_LINE = /^(page\s+\d+|transaction date|trans(?:action)? date|post(?:ing)? date|account summary|new balance|minimum payment|credit limit|total(?:s)?(?:\s|$)|interest charged|fees charged)/i;
const PAYMENT_WORDS = /\b(payment|thank you|credit|refund|return|reversal)\b/i;
const CLOSING_DATE = /(?:statement closing date|closing date|period ending)[:\s]+(\d{1,2}\/\d{1,2}\/\d{2,4}|\d{4}-\d{2}-\d{2})/i;
const STATEMENT_DATE = /statement date[:\s]+(\d{1,2}\/\d{1,2}\/\d{2,4}|\d{4}-\d{2}-\d{2})/i;
const PERIOD_RANGE = /(\d{1,2}\/\d{1,2}\/\d{2,4})\s*[-–]\s*(\d{1,2}\/\d{1,2}\/\d{2,4})/i;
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

/** Detects Chase Ink, Umpqua Visa, or a generic card layout from statement text. */
export function detectCardStatementProfile(text: string): CardStatementProfile {
  const lower = text.toLowerCase();
  if (lower.includes('umpqua')) return 'umpqua-visa';
  if (lower.includes('chase ink') || (lower.includes('chase') && lower.includes('ink'))) return 'chase-ink';
  if (lower.includes('chase') && (lower.includes('visa') || lower.includes('credit card') || lower.includes('ink'))) {
    return 'chase-ink';
  }
  return 'generic-card';
}

function profileLabel(profile: CardStatementProfile): string {
  if (profile === 'chase-ink') return 'Chase Ink credit card PDF';
  if (profile === 'umpqua-visa') return 'Umpqua Visa credit card PDF';
  return 'Generic credit card PDF';
}

function parseLooseDate(raw: string, fallbackYear: number | null): string | null {
  const s = raw.trim();
  try {
    if (/^\d{4}-\d{2}-\d{2}$/.test(s) || /^\d{1,2}\/\d{1,2}\/\d{2,4}$/.test(s)) {
      return parseBankDate(s, 'mdy');
    }
    const m = /^(\d{1,2})\/(\d{1,2})$/.exec(s);
    if (m === null || fallbackYear === null) return null;
    return parseBankDate(`${m[1] ?? ''}/${m[2] ?? ''}/${String(fallbackYear)}`, 'mdy');
  } catch {
    return null;
  }
}

function hasExplicitYear(raw: string): boolean {
  const s = raw.trim();
  return /^\d{4}-\d{2}-\d{2}$/.test(s) || /^\d{1,2}\/\d{1,2}\/\d{2,4}$/.test(s);
}

function inferYearlessDate(raw: string, closingDate: string | null): string | null {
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

function parseAmountToken(raw: string): bigint | null {
  const trimmed = raw.trim();
  const cr = /\s*CR$/i.test(trimmed);
  const core = cr ? trimmed.replace(/\s*CR$/i, '') : trimmed;
  try {
    const cents = parseBankAmount(core);
    if (cents === null) return null;
    return cr ? (cents < 0n ? -cents : cents) : cents;
  } catch {
    return null;
  }
}

function signedCardAmount(parsed: bigint, description: string, rawAmount: string): bigint {
  const creditMark = /CR$/i.test(rawAmount.trim()) || parsed < 0n || rawAmount.includes('(');
  if (creditMark || PAYMENT_WORDS.test(description)) return parsed < 0n ? -parsed : parsed;
  return parsed > 0n ? -parsed : parsed;
}

/** Content hash used when the issuer did not print a transaction id. */
export function cardContentHash(txnDate: string, postDate: string, description: string, amountCents: bigint): string {
  return statementContentHash(txnDate, postDate, description, amountCents);
}

/** Deterministic transaction id: issuer reference when present, otherwise the content hash. */
export function cardTransactionId(
  issuerRef: string | null,
  txnDate: string,
  postDate: string,
  description: string,
  amountCents: bigint,
): string {
  return statementTransactionId(issuerRef, txnDate, postDate, description, amountCents);
}

function issuerRefFromDescription(description: string): { description: string; issuerRef: string | null } {
  const m = /\b(?:ref(?:erence)?|txn|id)[:#\s-]*([A-Z0-9-]{6,})\b/i.exec(description);
  if (m?.[1] === undefined) return { description, issuerRef: null };
  return { description: cleanText(description.replace(m[0], ' ')), issuerRef: m[1] };
}

function pageOfLine(lines: readonly string[], index: number): number {
  let page = 1;
  for (let i = 0; i <= index; i += 1) {
    const line = lines[i] ?? '';
    const m = /^page\s+(\d+)/i.exec(line.trim());
    if (m?.[1] !== undefined) page = Number(m[1]);
    if (line.includes('\f')) page += 1;
  }
  return page;
}

interface ParsedBits {
  readonly txnRaw: string;
  readonly postRaw: string;
  readonly description: string;
  readonly amountRaw: string;
}

function matchRow(line: string): ParsedBits | null {
  const two = TWO_DATE_ROW.exec(line);
  if (two !== null) {
    return { txnRaw: two[1] ?? '', postRaw: two[2] ?? '', description: two[3] ?? '', amountRaw: two[4] ?? '' };
  }
  const one = ONE_DATE_ROW.exec(line);
  if (one === null) return null;
  return { txnRaw: one[1] ?? '', postRaw: one[1] ?? '', description: one[2] ?? '', amountRaw: one[3] ?? '' };
}

function buildRow(
  bits: ParsedBits,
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
  const amountCents = signedCardAmount(parsed, cleaned.description, bits.amountRaw);
  if (amountCents === 0n) return { error: 'zero amount' };
  const contentHash = cardContentHash(txnDate, postDate, cleaned.description, amountCents);
  return {
    line,
    page,
    txnDate,
    postDate,
    description: cleaned.description,
    amountCents,
    transactionId: cardTransactionId(cleaned.issuerRef, txnDate, postDate, cleaned.description, amountCents),
    contentHash,
    issuerRef: cleaned.issuerRef,
  };
}

function looksLikeTxn(line: string): boolean {
  return TWO_DATE_ROW.test(line) || ONE_DATE_ROW.test(line);
}

/**
 * Parses credit-card statement text into rows. A line that looks like a
 * transaction but cannot be read is an error; one error means the caller
 * should propose nothing from the file.
 */
export function parseCardStatementText(text: string): CardStatement {
  const profile = detectCardStatementProfile(text);
  const closingDate = findStatementClosingDate(text);
  const lines = text.split(/\r?\n/);
  const rows: CardStatementRow[] = [];
  const skipped: { line: number; message: string }[] = [];
  const errors: { line: number; message: string }[] = [];
  for (let i = 0; i < lines.length; i += 1) {
    const raw = (lines[i] ?? '').replace(/\f/g, '').trim();
    if (raw === '' || SKIP_LINE.test(raw)) {
      if (raw !== '') skipped.push({ line: i + 1, message: 'header or summary line' });
      continue;
    }
    const bits = matchRow(raw);
    if (bits === null) {
      if (looksLikeTxn(raw)) errors.push({ line: i + 1, message: 'unreadable card transaction line' });
      continue;
    }
    const built = buildRow(bits, i + 1, pageOfLine(lines, i), closingDate);
    if ('error' in built) {
      errors.push({ line: i + 1, message: built.error });
      continue;
    }
    rows.push(built);
    if (rows.length > MAX_CARD_ROWS) {
      errors.push({ line: i + 1, message: `more than ${String(MAX_CARD_ROWS)} card rows` });
      break;
    }
  }
  return { profile, label: profileLabel(profile), closingDate, rows, skipped, errors };
}

/** True when extracted PDF text looks like a credit-card statement rather than a receipt. */
export function looksLikeCardStatement(text: string): boolean {
  const parsed = parseCardStatementText(text);
  if (parsed.rows.length > 0) return true;
  const lower = text.toLowerCase();
  return (lower.includes('credit card') || lower.includes('visa') || lower.includes('mastercard') || lower.includes('ink'))
    && (lower.includes('transaction') || lower.includes('post date') || lower.includes('statement'));
}
