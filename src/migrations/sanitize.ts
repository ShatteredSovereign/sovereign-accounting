/**
 * Deterministic sanitization, strict money parsing, date normalization,
 * and account-class suggestion for untrusted external accounting exports (FM-012, FM-016, FM-023, FM-026).
 */
import { fail } from '../core/errors.ts';
import type { AccountClass } from '../core/events.ts';
import { scanUntrustedText } from '../security/sanitizer.ts';

const FORMULA_LEAD_RE = /^[\u0020\t\r\n]*[=+\-@\t\r]/;
const PLAIN_NUMBER_RE = /^\s*-?\d+(?:\.\d{1,2})?\s*$/;
const MONEY_CLEAN_RE = /^\(?-?\$?\s*[0-9,]+(?:\.[0-9]{1,2})?\)?$/;
const ISO_RE = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/;
const US_DATE_RE = /^(\d{1,2})[-/](\d{1,2})[-/](\d{2,4})$/;
const CENTS_PER_DOLLAR = 100n;
const SHORT_YEAR_LIMIT = 100;
const SHORT_YEAR_BASE = 2000;
const MIN_IMPORT_YEAR = 1900;
const MAX_IMPORT_YEAR = 2199;
const MAX_MONTH = 12;
const MAX_DAY = 31;
const YEAR_PAD = 4;
const MD_PAD = 2;

const ACCOUNT_TYPE_MAP: ReadonlyMap<string, AccountClass> = new Map<string, AccountClass>([
  ['bank', 'A'],
  ['cash', 'A'],
  ['ar', 'A'],
  ['accounts receivable', 'A'],
  ['accounts receivable (a/r)', 'A'],
  ['ocasset', 'A'],
  ['other current asset', 'A'],
  ['other current assets', 'A'],
  ['current asset', 'A'],
  ['fixasset', 'A'],
  ['fixed asset', 'A'],
  ['fixed assets', 'A'],
  ['A', 'A'],
  ['asset', 'A'],
  ['assets', 'A'],
  ['inventory', 'A'],
  ['prepayment', 'A'],
  ['prepaid', 'A'],
  ['prepaid expense', 'A'],
  ['prepaid expenses', 'A'],
  ['ap', 'L'],
  ['accounts payable', 'L'],
  ['accounts payable (a/p)', 'L'],
  ['ccard', 'L'],
  ['credit card', 'L'],
  ['ocliab', 'L'],
  ['other current liability', 'L'],
  ['other current liabilities', 'L'],
  ['current liability', 'L'],
  ['ltliab', 'L'],
  ['long term liability', 'L'],
  ['long-term liability', 'L'],
  ['L', 'L'],
  ['liability', 'L'],
  ['liabilities', 'L'],
  ['sales tax', 'L'],
  ['sales tax payable', 'L'],
  ['sales tax liability', 'L'],
  ['E', 'E'],
  ['equity', 'E'],
  ['owner equity', 'E'],
  ['retained earnings', 'E'],
  ['inc', 'R'],
  ['exinc', 'R'],
  ['income', 'R'],
  ['other income', 'R'],
  ['R', 'R'],
  ['revenue', 'R'],
  ['sales', 'R'],
  ['cogs', 'X'],
  ['cost of goods sold', 'X'],
  ['cost of sales', 'X'],
  ['direct costs', 'X'],
  ['exp', 'X'],
  ['exexp', 'X'],
  ['X', 'X'],
  ['expense', 'X'],
  ['expenses', 'X'],
  ['other expense', 'X'],
  ['overhead', 'X'],
]);

/** Sanitizes untrusted text by stripping invisible Unicode/control chars and neutralizing CSV formulas. */
export function sanitizeImportText(raw: string): { readonly value: string; readonly modified: boolean } {
  const scanned = scanUntrustedText(raw);
  let text = scanned.cleanText.replace(/[\r\n]+/g, ' ').trim();
  let modified = scanned.invisibleCount > 0 || text !== raw.trim();
  if (text.length > 0 && FORMULA_LEAD_RE.test(text) && !PLAIN_NUMBER_RE.test(text)) {
    text = "'" + text;
    modified = true;
  }
  return { value: text, modified };
}

function parseUnsignedDollarsCents(unsigned: string): bigint {
  const dotIdx = unsigned.indexOf('.');
  const dollarStr = dotIdx >= 0 ? unsigned.slice(0, dotIdx) : unsigned;
  const fracStr = dotIdx >= 0 ? unsigned.slice(dotIdx + 1) : '';
  return BigInt(dollarStr || '0') * CENTS_PER_DOLLAR + BigInt(fracStr.padEnd(2, '0'));
}

/** Parses a formatted currency string into exact bigint cents without floating-point arithmetic. */
export function parseMoneyCentsStrict(raw: string, label: string): bigint {
  const trimmed = raw.trim();
  if (trimmed === '' || trimmed === '-') return 0n;
  if (!MONEY_CLEAN_RE.test(trimmed)) {
    fail('INVALID_INPUT', 'Invalid monetary amount for ' + label + ': "' + trimmed + '"');
  }
  const parenNeg = trimmed.startsWith('(') && trimmed.endsWith(')');
  const stripped = trimmed.replace(/[()$,\s]/g, '');
  const negative = parenNeg || stripped.startsWith('-');
  const unsigned = stripped.startsWith('-') ? stripped.slice(1) : stripped;
  const total = parseUnsignedDollarsCents(unsigned);
  return negative ? -total : total;
}

/** Normalizes YYYY-MM-DD, YYYY/MM/DD, or MM/DD/YYYY into strict YYYY-MM-DD. */
export function normalizeImportDate(raw: string, label: string): string {
  const clean = raw.trim();
  const iso = ISO_RE.exec(clean);
  if (iso !== null) {
    return formatValidatedDate(Number(iso[1]), Number(iso[2]), Number(iso[3]), label);
  }
  const us = US_DATE_RE.exec(clean);
  if (us !== null) {
    const rawYear = Number(us[3]);
    const year = rawYear < SHORT_YEAR_LIMIT ? SHORT_YEAR_BASE + rawYear : rawYear;
    return formatValidatedDate(year, Number(us[1]), Number(us[2]), label);
  }
  fail('INVALID_INPUT', 'Invalid date for ' + label + ': "' + clean + '"');
}

function isDateInBounds(year: number, month: number, day: number): boolean {
  const yOk = year >= MIN_IMPORT_YEAR && year <= MAX_IMPORT_YEAR;
  const mOk = month >= 1 && month <= MAX_MONTH;
  const dOk = day >= 1 && day <= MAX_DAY;
  return yOk && mOk && dOk;
}

function isExactCalendarDate(year: number, month: number, day: number): boolean {
  const dt = new Date(Date.UTC(year, month - 1, day));
  const yMatch = dt.getUTCFullYear() === year;
  const mMatch = dt.getUTCMonth() + 1 === month;
  const dMatch = dt.getUTCDate() === day;
  return yMatch && mMatch && dMatch;
}

function formatValidatedDate(year: number, month: number, day: number, label: string): string {
  if (!isDateInBounds(year, month, day)) {
    fail('INVALID_INPUT', 'Out-of-range date for ' + label + ': ' + String(year) + '-' + String(month) + '-' + String(day));
  }
  if (!isExactCalendarDate(year, month, day)) {
    fail('INVALID_INPUT', 'Non-existent calendar date for ' + label + ': ' + String(year) + '-' + String(month) + '-' + String(day));
  }
  return String(year).padStart(YEAR_PAD, '0') + '-' + String(month).padStart(MD_PAD, '0') + '-' + String(day).padStart(MD_PAD, '0');
}

const EXPENSE_FEE_HINTS = ['bank fees', 'bank charges', 'bank service charges', 'merchant fees'] as const;

const NAME_HINTS: readonly (readonly [readonly string[], AccountClass])[] = [
  [['prepaid'], 'A'],
  [['sales tax'], 'L'],
  [['cash', 'checking', 'bank', 'receivable', 'equipment', 'depreciation'], 'A'],
  [['payable', 'loan', 'credit card'], 'L'],
  [['equity', 'retained', 'capital', 'stock'], 'E'],
  [['sales', 'revenue', 'income'], 'R'],
];

const CODE_PREFIX_RE = /^(\d)/;
const PREFIX_CLASS: Readonly<Record<string, AccountClass>> = {
  '1': 'A', '2': 'L', '3': 'E', '4': 'R', '5': 'X', '6': 'X', '7': 'X', '8': 'X', '9': 'X',
};

function classFromAccountCode(accountCode: string): AccountClass | undefined {
  const digit = CODE_PREFIX_RE.exec(accountCode.trim())?.[1];
  return digit === undefined ? undefined : PREFIX_CLASS[digit];
}

function classFromNameHints(accountName: string): AccountClass | undefined {
  const lowerName = accountName.trim().toLowerCase();
  if (EXPENSE_FEE_HINTS.some((kw) => lowerName.includes(kw))) return 'X';
  if (lowerName.startsWith('prepaid')) return 'A';
  for (const [keywords, cls] of NAME_HINTS) {
    if (keywords.some((kw) => lowerName.includes(kw))) return cls;
  }
  return undefined;
}

/**
 * Maps an external account type, number, or name to a canonical AccountClass (FM-026).
 * Explicit type/class wins; otherwise a numeric COA prefix; keywords only when no code exists.
 */
export function suggestAccountClass(sourceType: string, accountName = '', accountCode = ''): AccountClass {
  const direct = ACCOUNT_TYPE_MAP.get(sourceType.trim().toLowerCase());
  if (direct !== undefined) return direct;
  const fromCode = classFromAccountCode(accountCode);
  if (fromCode !== undefined) return fromCode;
  return classFromNameHints(accountName) ?? 'X';
}
