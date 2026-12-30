/**
 * Vendor / payee roster CSVs used for W-9 tracking and 1099 summaries.
 * Header aliases vary; amounts are not on this file. TINs stay masked text.
 */
import { decodeText, normalizeCsvHeader, readCsv } from '../core/csv.ts';
import { fail } from '../core/errors.ts';

const MAX_ROSTER_ROWS = 10_000;

/** One vendor from a roster CSV. */
export interface VendorRosterRow {
  readonly vendorId: string;
  readonly legalName: string;
  readonly classification: string;
  readonly w9OnFile: boolean;
  readonly notes: string;
}

function truthyW9(raw: string): boolean {
  const v = raw.trim().toLowerCase();
  return v === 'yes' || v === 'true' || v === 'y' || v === 'w-9' || v === 'w9' || v === 'on file';
}

function col(names: readonly string[], options: readonly string[]): number {
  return names.findIndex((n) => options.includes(n));
}

function cell(fields: readonly string[], idx: number): string {
  if (idx < 0) return '';
  return (fields[idx] ?? '').trim();
}

interface RosterCols {
  readonly idIdx: number;
  readonly nameIdx: number;
  readonly classIdx: number;
  readonly w9Idx: number;
  readonly notesIdx: number;
}

function rosterColumns(names: readonly string[]): RosterCols {
  const idIdx = col(names, ['vendor id', 'payee id', 'id']);
  const nameIdx = col(names, ['legal name', 'vendor name', 'payee name', 'name']);
  if (idIdx < 0 && nameIdx < 0) fail('INVALID_INPUT', 'vendor roster needs a vendor id or legal name column');
  return {
    idIdx,
    nameIdx,
    classIdx: col(names, ['w9 tax classification', 'tax classification', 'entity type', 'classification']),
    w9Idx: names.findIndex((n) => n === 'w9 on file' || n === 'w 9 on file' || n.includes('tax form on file') || n === 'w9' || n.endsWith(' on file')),
    notesIdx: col(names, ['notes', 'relationship and scope', 'scope']),
  };
}

function rosterRow(fields: readonly string[], line: number, cols: RosterCols): VendorRosterRow {
  const legalName = cell(fields, cols.nameIdx) || cell(fields, cols.idIdx);
  const vendorId = cell(fields, cols.idIdx) || legalName.toLowerCase().replace(/[^a-z0-9]+/g, '-');
  if (vendorId === '' || legalName === '') fail('INVALID_INPUT', `vendor roster line ${String(line)} is missing an id or name`);
  return {
    vendorId,
    legalName,
    classification: cell(fields, cols.classIdx) || 'other',
    w9OnFile: truthyW9(cell(fields, cols.w9Idx)),
    notes: cell(fields, cols.notesIdx),
  };
}

/** Parse a vendor roster. Missing id or name on a data row refuses that file. */
export function parseVendorRosterCsv(bytes: Buffer): readonly VendorRosterRow[] {
  const records = readCsv(decodeText(bytes).text);
  if (records.length < 2) fail('INVALID_INPUT', 'vendor roster must include a header and at least one row');
  const header = records[0];
  if (header === undefined) fail('INVALID_INPUT', 'vendor roster has no header');
  const cols = rosterColumns(header.fields.map(normalizeCsvHeader));
  const rows: VendorRosterRow[] = [];
  for (const rec of records.slice(1)) {
    if (rec.fields.every((f) => f.trim() === '')) continue;
    if (rows.length >= MAX_ROSTER_ROWS) fail('INVALID_INPUT', 'vendor roster has too many rows');
    rows.push(rosterRow(rec.fields, rec.line, cols));
  }
  if (rows.length === 0) fail('INVALID_INPUT', 'vendor roster has no data rows');
  return rows;
}
