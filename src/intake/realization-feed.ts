/**
 * 1099-B and 1099-DA realization reports are tax-lot schedules, not cash
 * ledger lines. Each lot keeps its own identity so a shared sale id never
 * collapses sibling lots or suppresses the matching activity-CSV cash row.
 */
import { normalizeCsvHeader, type CsvRecord } from '../core/csv.ts';

/** True when headers are a 1099-B proceeds schedule. */
export function looksLike1099BHeaders(names: readonly string[]): boolean {
  return names.includes('sale txn id') && names.includes('date sold') && names.includes('proceeds box 1d');
}

/** True when headers are a 1099-DA digital-asset proceeds schedule. */
export function looksLike1099DaHeaders(names: readonly string[]): boolean {
  return names.includes('sale txn id') && names.includes('date sold') && names.includes('net proceeds box 1f');
}

/** True when the CSV is a tax realization report rather than a cash statement. */
export function looksLikeRealizationHeaders(names: readonly string[]): boolean {
  return looksLike1099BHeaders(names) || looksLike1099DaHeaders(names);
}

function cellByHeader(rec: CsvRecord, header: readonly string[], name: string): string {
  const i = header.findIndex((h) => normalizeCsvHeader(h) === name);
  if (i < 0) return '';
  return (rec.fields[i] ?? '').trim();
}

function firstCell(rec: CsvRecord, header: readonly string[], names: readonly string[]): string {
  for (const name of names) {
    const value = cellByHeader(rec, header, name);
    if (value !== '') return value;
  }
  return '';
}

/**
 * Lot identity for a realization row. The sale id alone is not unique: one
 * disposal is often reported as several lots that share `sale_txn_id`.
 */
export function realizationLotExternalId(
  saleId: string,
  rec: CsvRecord,
  header: readonly string[],
): string {
  const kind = looksLike1099DaHeaders(header.map(normalizeCsvHeader)) ? '1099-DA' : '1099-B';
  const acquired = firstCell(rec, header, ['date acquired']);
  const basis = firstCell(rec, header, ['cost basis box 1e', 'cost basis box 1g']);
  const proceeds = firstCell(rec, header, ['proceeds box 1d', 'net proceeds box 1f']);
  const units = firstCell(rec, header, ['quantity', 'units sold']);
  return `${kind}:${saleId}|acq:${acquired}|basis:${basis}|proceeds:${proceeds}|units:${units}|line:${String(rec.line)}`;
}

/** Note stored with a realization extract so reviewers know cash came from the activity CSV. */
export function realizationCashNote(lotCount: number): string {
  return `${String(lotCount)} tax lot(s) read from a 1099-B/1099-DA realization report; `
    + 'cash proposals come from the brokerage or exchange activity CSV, so these lots were not proposed to the cash account';
}
