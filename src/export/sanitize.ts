/**
 * Pure validation, numeric formatting, and formula/CSV/IIF injection defense
 * for bookkeeping exports. Zero I/O side effects.
 */
import { fail } from '../core/errors.ts';
import { isoDate } from '../core/validate.ts';
import {
  MAX_PENNY_TOLERANCE_CENTS,
  type ExportJournalEntry,
  type ExportJournalLine,
  type ExportTrialBalance,
} from './types.ts';

const CENTS_PER_DOLLAR = 100n;
const DECIMAL_PAD_WIDTH = 2;
const MIN_JOURNAL_LINES = 2;
const MAX_OBJECT_DEPTH = 16;
const ISO_YEAR_INDEX = 0;
const ISO_MONTH_INDEX = 1;
const ISO_DAY_INDEX = 2;

const FORMULA_TRIGGER_CHARS = new Set(['=', '+', '-', '@', '\t', '\r']);
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const NUMERIC_CELL_PATTERN = /^-?\d+(?:\.\d{1,2})?$/;
const CSV_QUOTE_PATTERN = /[",\r\n]/;
const CONTROL_WHITESPACE_PATTERN = /[\t\r\n]+/g;

/**
 * Neutralizes spreadsheet formula injection in untrusted text cells by prefixing
 * leading formula triggers (=, +, -, @, tab, CR) with a single quote.
 * Never call this on numeric debit/credit/amount cells.
 */
export function neutralizeFormulaCell(value: string): string {
  if (value.length === 0) return value;
  const firstChar = value[0] ?? '';
  const trimmedFirst = value.trimStart()[0] ?? '';
  if (FORMULA_TRIGGER_CHARS.has(firstChar) || FORMULA_TRIGGER_CHARS.has(trimmedFirst)) {
    return `'${value}`;
  }
  return value;
}

/**
 * Escapes one CSV cell per RFC 4180. Text cells are formula-neutralized;
 * numeric cells are strictly validated as decimal numbers without altering signs.
 */
export function escapeCsvCell(value: string, numeric = false): string {
  if (numeric) {
    if (value !== '' && !NUMERIC_CELL_PATTERN.test(value)) {
      fail('INVALID_INPUT', `numeric export cell is not a valid decimal: ${value}`);
    }
    return value;
  }
  const safe = neutralizeFormulaCell(value);
  if (CSV_QUOTE_PATTERN.test(safe) || safe.startsWith(' ') || safe.endsWith(' ')) {
    return `"${safe.replaceAll('"', '""')}"`;
  }
  return safe;
}

/** Formats one row of CSV cells using CRLF-free deterministic LF line endings. */
export function formatCsvRow(cells: readonly string[]): string {
  return cells.join(',');
}

/**
 * Escapes one QuickBooks Desktop IIF tab-delimited field.
 * Collapses embedded tabs and line breaks so untrusted text cannot inject IIF rows,
 * and neutralizes formula triggers on text fields.
 */
export function escapeIifField(value: string, numeric = false): string {
  if (numeric) {
    if (!NUMERIC_CELL_PATTERN.test(value)) {
      fail('INVALID_INPUT', `numeric IIF field is not a valid decimal: ${value}`);
    }
    return value;
  }
  const singleLine = value.replace(CONTROL_WHITESPACE_PATTERN, ' ').trim();
  return neutralizeFormulaCell(singleLine);
}

/**
 * Formats integer cents as an exact two-decimal string (e.g. -12550n -> "-125.50").
 * Uses bigint arithmetic so large ledger balances never lose floating-point precision.
 */
export function formatCentsDecimal(cents: bigint): string {
  const negative = cents < 0n;
  const abs = negative ? -cents : cents;
  const dollars = abs / CENTS_PER_DOLLAR;
  const rem = (abs % CENTS_PER_DOLLAR).toString().padStart(DECIMAL_PAD_WIDTH, '0');
  return `${negative ? '-' : ''}${dollars.toString()}.${rem}`;
}

/** Converts a validated ISO date (YYYY-MM-DD) into QuickBooks Desktop IIF date format (MM/DD/YYYY). */
export function formatIifDate(date: string): string {
  const valid = isoDate(date, 'date');
  const parts = valid.split('-');
  return `${parts[ISO_MONTH_INDEX]}/${parts[ISO_DAY_INDEX]}/${parts[ISO_YEAR_INDEX]}`;
}

/**
 * Rejects prototype-pollution keys (__proto__, constructor, prototype) anywhere
 * in an untrusted input graph up to a bounded depth.
 */
function checkArrayElements(items: readonly unknown[], path: string, depth: number): void {
  for (let i = 0; i < items.length; i += 1) {
    assertSafeObjectKeys(items[i], `${path}[${String(i)}]`, depth + 1);
  }
}

function checkObjectProperties(obj: object, path: string, depth: number): void {
  for (const key of Object.getOwnPropertyNames(obj)) {
    if (FORBIDDEN_KEYS.has(key)) {
      fail('INVALID_INPUT', `${path} contains forbidden prototype key "${key}"`);
    }
    const prop = Object.getOwnPropertyDescriptor(obj, key)?.value as unknown;
    assertSafeObjectKeys(prop, `${path}.${key}`, depth + 1);
  }
}

/** Rejects prototype-pollution keys (__proto__, constructor, prototype) in an untrusted input graph. */
export function assertSafeObjectKeys(value: unknown, path = 'input', depth = 0): void {
  if (depth > MAX_OBJECT_DEPTH) {
    fail('INVALID_INPUT', `${path} exceeds maximum nesting depth (${String(MAX_OBJECT_DEPTH)})`);
  }
  if (value === null || typeof value !== 'object') return;
  if (Array.isArray(value)) {
    checkArrayElements(value, path, depth);
    return;
  }
  checkObjectProperties(value, path, depth);
}

/** Validates the allowed penny-tolerance bound (0n or at most 1n). */
export function normalizeTolerance(maxImbalanceCents = 0n): bigint {
  if (maxImbalanceCents < 0n || maxImbalanceCents > MAX_PENNY_TOLERANCE_CENTS) {
    fail('INVALID_INPUT', 'maxImbalanceCents must be 0n or 1n (penny tolerance)');
  }
  return maxImbalanceCents;
}

function validateJournalLine(line: ExportJournalLine, entryNo: string, index: number): void {
  if (line.accountNumber.trim().length === 0) {
    fail('INVALID_INPUT', `entry ${entryNo} line ${String(index + 1)} has empty accountNumber`);
  }
  if (line.debitCents < 0n || line.creditCents < 0n) {
    fail('INVALID_INPUT', `entry ${entryNo} line ${String(index + 1)} has negative debit or credit`);
  }
  const hasDebit = line.debitCents > 0n;
  const hasCredit = line.creditCents > 0n;
  if (hasDebit === hasCredit) {
    fail('INVALID_INPUT', `entry ${entryNo} line ${String(index + 1)} must have exactly one positive side`);
  }
}

/**
 * Validates that a journal entry has valid ISO date, at least two valid lines,
 * and balanced debits and credits within tolerance.
 */
export function validateBalancedEntry(
  entry: ExportJournalEntry,
  maxImbalanceCents = 0n,
): { debitCents: bigint; creditCents: bigint } {
  const tolerance = normalizeTolerance(maxImbalanceCents);
  assertSafeObjectKeys(entry, 'entry');
  if (entry.entryNo.trim().length === 0) {
    fail('INVALID_INPUT', 'journal entry must have a non-empty entryNo');
  }
  isoDate(entry.date, 'entry.date');
  if (entry.lines.length < MIN_JOURNAL_LINES) {
    fail('UNBALANCED', `entry ${entry.entryNo} must have at least two lines`);
  }
  let debitCents = 0n;
  let creditCents = 0n;
  for (let i = 0; i < entry.lines.length; i += 1) {
    const line = entry.lines[i];
    if (line === undefined) continue;
    validateJournalLine(line, entry.entryNo, i);
    debitCents += line.debitCents;
    creditCents += line.creditCents;
  }
  const diff = debitCents >= creditCents ? debitCents - creditCents : creditCents - debitCents;
  if (diff > tolerance) {
    fail(
      'UNBALANCED',
      `entry ${entry.entryNo} is unbalanced: debits ${formatCentsDecimal(debitCents)} != credits ${formatCentsDecimal(creditCents)}`,
    );
  }
  return { debitCents, creditCents };
}

/**
 * Validates that a trial balance has non-negative debit/credit columns and
 * that total debits equal total credits within tolerance.
 */
export function validateTrialBalance(
  tb: ExportTrialBalance,
  maxImbalanceCents = 0n,
): { debitCents: bigint; creditCents: bigint } {
  const tolerance = normalizeTolerance(maxImbalanceCents);
  assertSafeObjectKeys(tb, 'trialBalance');
  if (tb.asOf !== null) isoDate(tb.asOf, 'trialBalance.asOf');
  let debitCents = 0n;
  let creditCents = 0n;
  for (const row of tb.rows) {
    if (row.debitCents < 0n || row.creditCents < 0n) {
      fail('INVALID_INPUT', `trial balance row ${row.accountNumber} has negative debit or credit`);
    }
    debitCents += row.debitCents;
    creditCents += row.creditCents;
  }
  const diff = debitCents >= creditCents ? debitCents - creditCents : creditCents - debitCents;
  if (diff > tolerance) {
    fail(
      'UNBALANCED',
      `trial balance is unbalanced: debits ${formatCentsDecimal(debitCents)} != credits ${formatCentsDecimal(creditCents)}`,
    );
  }
  return { debitCents, creditCents };
}
