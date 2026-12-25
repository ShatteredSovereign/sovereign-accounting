/**
 * Legacy incumbent software proforma / trial-balance grouping CSV importer
 * (ProSystem fx, UltraTax, Lacerte, QBD, QBO, Xero) into sovereign.proforma.v1.
 * Pure, zero-I/O, exact bigint cents with zero-LLM untrusted-text sanitization.
 */
import { readCsv } from '../core/csv.ts';
import { fail } from '../core/errors.ts';
import type { AccountClass } from '../core/events.ts';
import { parseMoney } from '../core/money.ts';
import { scanUntrustedText } from '../security/sanitizer.ts';
import type { WorkspaceTier } from '../templates/coa-templates.ts';
import {
  buildProformaPackage,
  type ProformaAccountRecord,
  type ProformaPackage,
} from './proforma.ts';

const VALID_CLASSES: ReadonlySet<string> = new Set(['A', 'L', 'E', 'R', 'X']);

interface ColumnMap {
  readonly acct: number;
  readonly name: number;
  readonly cls: number;
  readonly bal: number;
  readonly group: number;
  readonly tax: number;
  readonly lead: number;
}

function findHeaderCol(headers: readonly string[], aliases: readonly string[]): number {
  return headers.findIndex((h) => aliases.includes(h.trim().toLowerCase()));
}

function cleanCell(fields: readonly string[], idx: number, fallback: string): string {
  if (idx < 0) return fallback;
  const raw = (fields[idx] ?? '').trim();
  return raw === '' ? fallback : scanUntrustedText(raw).cleanText;
}

function parseLegacyAmount(raw: string): bigint {
  const normalized = /^-?[0-9]+$/.test(raw) ? `${raw}.00` : raw;
  return parseMoney(normalized);
}

function parseLegacyProformaRow(
  fields: readonly string[],
  cols: ColumnMap,
  line: number,
): ProformaAccountRecord {
  const account = cleanCell(fields, cols.acct, '');
  const name = cleanCell(fields, cols.name, '');
  const rawClass = cleanCell(fields, cols.cls, '').toUpperCase();
  if (account === '' || name === '' || !VALID_CLASSES.has(rawClass)) {
    fail('INVALID_INPUT', `legacy proforma CSV line ${line} missing valid account, name, or class (A/L/E/R/X)`);
  }
  const lead = cleanCell(fields, cols.lead, '');
  return {
    account,
    name,
    class: rawClass as AccountClass,
    priorBalanceCents: parseLegacyAmount(cleanCell(fields, cols.bal, '0.00')),
    fsGroup: cleanCell(fields, cols.group, 'Unassigned'),
    taxLine: cleanCell(fields, cols.tax, 'Unmapped'),
    leadSheetRef: lead === '' ? null : lead,
  };
}

/**
 * Import prior-year trial balance & grouping tables from legacy incumbent software CSV exports
 * (ProSystem fx, UltraTax, Lacerte, QBD, QBO, Xero) into a canonical sovereign.proforma.v1 package.
 */
export function importProformaCsv(
  csvText: string,
  meta: {
    readonly clientId: string;
    readonly clientName: string;
    readonly tier: WorkspaceTier;
    readonly priorYear: number;
    readonly generatedAt: string;
    readonly booksHeadHash: string;
  },
): ProformaPackage {
  const records = readCsv(csvText);
  const header = records[0];
  if (header === undefined || records.length < 2) {
    fail('INVALID_INPUT', 'legacy proforma CSV must contain a header row and at least one account row');
  }
  const cols: ColumnMap = {
    acct: findHeaderCol(header.fields, ['account', 'account number', 'acct', 'acct #']),
    name: findHeaderCol(header.fields, ['name', 'account name', 'description']),
    cls: findHeaderCol(header.fields, ['class', 'type', 'account class']),
    bal: findHeaderCol(header.fields, ['prior balance', 'py balance', 'balance', 'ending balance']),
    group: findHeaderCol(header.fields, ['fs group', 'grouping', 'group']),
    tax: findHeaderCol(header.fields, ['tax line', 'tax code', 'tax mapping']),
    lead: findHeaderCol(header.fields, ['lead sheet', 'leadsheet', 'wp ref']),
  };
  if (cols.acct < 0 || cols.name < 0 || cols.cls < 0 || cols.bal < 0) {
    fail('INVALID_INPUT', 'legacy proforma CSV requires Account, Name, Class, and Balance columns');
  }
  return buildProformaPackage({
    ...meta,
    accounts: records.slice(1).map((rec) => parseLegacyProformaRow(rec.fields, cols, rec.line)),
    payerShells: [],
    recurringAjeTemplates: [],
    carryforwardSchedules: [],
    leadSheets: [],
  });
}
