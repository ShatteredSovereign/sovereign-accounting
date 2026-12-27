/**
 * Tax-year cutoff for statement rows. Credit-card and check activity is assigned
 * by transaction date, not post date, so a Nov–Dec–Jan statement splits cleanly
 * and a prior-year check that clears in January stays a prior-year cutoff item.
 */
import { fail } from '../core/errors.ts';

const MIN_TAX_YEAR = 1900;
const MAX_TAX_YEAR = 2200;

/** One statement row that can be placed in a tax year. */
export interface TaxYearDatedRow {
  readonly txnDate: string;
  readonly postDate: string;
}

/** Prior-year row whose cash cleared in the requested tax year (uncleared check / late post). */
export interface PriorYearCutoffItem<T extends TaxYearDatedRow> {
  readonly row: T;
  readonly reason: 'prior_year_uncleared' | 'prior_year_transaction';
}

/** Partition of statement rows around one tax year, keyed by txn_date. */
export interface TaxYearSplit<T extends TaxYearDatedRow> {
  readonly taxYear: number;
  readonly inYear: readonly T[];
  readonly priorYear: readonly T[];
  readonly laterYear: readonly T[];
  readonly priorYearCutoff: readonly PriorYearCutoffItem<T>[];
}

/** Validates a four-digit tax year used by intake cutoff and 1099 evaluation. */
export function assertTaxYear(taxYear: number): number {
  if (!Number.isInteger(taxYear) || taxYear < MIN_TAX_YEAR || taxYear > MAX_TAX_YEAR) {
    fail('INVALID_INPUT', `taxYear must be an integer between ${String(MIN_TAX_YEAR)} and ${String(MAX_TAX_YEAR)}`);
  }
  return taxYear;
}

function yearOf(iso: string): number {
  return Number(iso.slice(0, 4));
}

function cutoffReason(row: TaxYearDatedRow, taxYear: number): PriorYearCutoffItem<TaxYearDatedRow>['reason'] {
  return yearOf(row.postDate) === taxYear ? 'prior_year_uncleared' : 'prior_year_transaction';
}

/**
 * Splits rows by txn_date into the requested tax year, earlier years, and later years.
 * Prior-year rows that post in the requested year are listed as uncleared cutoff items.
 */
export function splitRowsByTaxYear<T extends TaxYearDatedRow>(
  rows: readonly T[],
  taxYear: number,
): TaxYearSplit<T> {
  const year = assertTaxYear(taxYear);
  const inYear: T[] = [];
  const priorYear: T[] = [];
  const laterYear: T[] = [];
  const priorYearCutoff: PriorYearCutoffItem<T>[] = [];
  for (const row of rows) {
    const txnYear = yearOf(row.txnDate);
    if (txnYear === year) {
      inYear.push(row);
      continue;
    }
    if (txnYear > year) {
      laterYear.push(row);
      continue;
    }
    priorYear.push(row);
    priorYearCutoff.push({ row, reason: cutoffReason(row, year) });
  }
  return { taxYear: year, inYear, priorYear, laterYear, priorYearCutoff };
}

/** Human-readable notes for a tax-year split, including prior-year uncleared checks. */
export function taxYearSplitNotes<T extends TaxYearDatedRow>(split: TaxYearSplit<T>): string[] {
  const notes: string[] = [];
  notes.push(
    `tax year ${String(split.taxYear)}: ${String(split.inYear.length)} row(s) by txn_date; `
    + `${String(split.priorYear.length)} prior-year; ${String(split.laterYear.length)} later-year`,
  );
  const uncleared = split.priorYearCutoff.filter((c) => c.reason === 'prior_year_uncleared');
  if (uncleared.length > 0) {
    notes.push(
      `${String(uncleared.length)} prior-year cutoff item(s) cleared in ${String(split.taxYear)} `
      + '(for example uncleared checks); kept out of this tax year by txn_date',
    );
  }
  return notes;
}
