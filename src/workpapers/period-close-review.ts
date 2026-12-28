/**
 * Pre-close review for the Period Close screen. Combines the CPA close-exception
 * report with unresolved forensic findings and rounding exceptions. Never locks
 * a period; a human still chooses the through-date and records the reason.
 */
import type { Books } from '../core/books.ts';
import type { CloseExceptionReport } from '../core/close-exceptions.ts';
import { fail } from '../core/errors.ts';
import { formatMoney } from '../core/money.ts';
import type { PeriodLockEvent, PeriodLockState } from '../core/period-control.ts';
import { isoDate } from '../core/validate.ts';
import { escapeCsvCell } from '../export/sanitize.ts';
import { runForensicScan } from './forensic-scan.ts';

const MIN_TAX_YEAR = 1900;
const MAX_TAX_YEAR = 9999;
const MONTHS_IN_YEAR = 12;
const GREGORIAN_CENTURY = 100;
const GREGORIAN_CYCLE = 400;
const FEBRUARY = 2;
const LEAP_FEBRUARY_DAYS = 29;
const COMMON_FEBRUARY_DAYS = 28;
const SHORT_MONTH_DAYS = 30;
const LONG_MONTH_DAYS = 31;
const SHORT_MONTHS = new Set([4, 6, 9, 11]);

/** One selectable accounting period ending on a calendar month-end. */
export interface PeriodCloseOption {
  readonly id: string;
  readonly label: string;
  readonly throughDate: string;
  readonly status: 'open' | 'locked';
}

/** One forensic finding surfaced as a close blocker. */
export interface PeriodCloseForensicItem {
  readonly id: string;
  readonly kind: string;
  readonly account: string;
  readonly summary: string;
  readonly varianceCents: string;
  readonly varianceLabel: string;
}

/** One rounding check surfaced before lock. */
export interface PeriodCloseRoundingItem {
  readonly tag: string;
  readonly auditNote: string;
  readonly deltaCents: string;
}

/** Full pre-close packet the Period Close screen renders. */
export interface PeriodCloseReview {
  readonly asOfRecordedAt: string;
  readonly selectedThrough: string;
  readonly lock: PeriodLockState;
  readonly periods: readonly PeriodCloseOption[];
  readonly exceptions: CloseExceptionReport;
  readonly forensicFindings: readonly PeriodCloseForensicItem[];
  readonly rounding: readonly PeriodCloseRoundingItem[];
  readonly blockers: readonly string[];
  readonly blockerCount: number;
  readonly autoRollover: false;
}

function assertTaxYear(year: number): number {
  if (!Number.isInteger(year) || year < MIN_TAX_YEAR || year > MAX_TAX_YEAR) {
    fail('INVALID_INPUT', 'taxYear must be a four-digit calendar year');
  }
  return year;
}

function isLeapYear(year: number): boolean {
  return year % 4 === 0 && (year % GREGORIAN_CENTURY !== 0 || year % GREGORIAN_CYCLE === 0);
}

function daysInMonth(year: number, month: number): number {
  if (month === FEBRUARY) return isLeapYear(year) ? LEAP_FEBRUARY_DAYS : COMMON_FEBRUARY_DAYS;
  return SHORT_MONTHS.has(month) ? SHORT_MONTH_DAYS : LONG_MONTH_DAYS;
}

/** Last calendar day of the month that contains `iso`. */
export function monthEndOf(iso: string): string {
  const date = isoDate(iso);
  const year = Number(date.slice(0, 4));
  const month = Number(date.slice(5, 7));
  const day = daysInMonth(year, month);
  return `${date.slice(0, 7)}-${String(day).padStart(2, '0')}`;
}

function addMonths(year: number, month: number, delta: number): { year: number; month: number } {
  const idx = year * MONTHS_IN_YEAR + (month - 1) + delta;
  if (!Number.isInteger(idx) || idx < 0) fail('INVALID_INPUT', 'period month arithmetic overflowed');
  return { year: Math.floor(idx / MONTHS_IN_YEAR), month: (idx % MONTHS_IN_YEAR) + 1 };
}

function postedDates(books: Books): string[] {
  return books.generalLedger().flatMap((acct) => acct.lines.map((line) => line.date));
}

function periodStatus(throughDate: string, closedThrough: string | null): 'open' | 'locked' {
  return closedThrough !== null && closedThrough >= throughDate ? 'locked' : 'open';
}

function buildPeriodOptions(dates: readonly string[], asOfDate: string, closedThrough: string | null): PeriodCloseOption[] {
  const stamps = dates.length === 0 ? [asOfDate] : [...dates, asOfDate];
  const sorted = [...stamps].sort();
  const first = sorted[0] ?? asOfDate;
  const last = sorted[sorted.length - 1] ?? asOfDate;
  let year = Number(first.slice(0, 4));
  let month = Number(first.slice(5, 7));
  const endYear = Number(last.slice(0, 4));
  const endMonth = Number(last.slice(5, 7));
  const options: PeriodCloseOption[] = [];
  while (year < endYear || (year === endYear && month <= endMonth)) {
    const throughDate = monthEndOf(`${String(year)}-${String(month).padStart(2, '0')}-01`);
    options.push({
      id: throughDate.slice(0, 7),
      label: throughDate.slice(0, 7),
      throughDate,
      status: periodStatus(throughDate, closedThrough),
    });
    const next = addMonths(year, month, 1);
    year = next.year;
    month = next.month;
  }
  return options;
}

function defaultThroughDate(dates: readonly string[], asOfDate: string): string {
  if (dates.length === 0) return monthEndOf(asOfDate);
  const latest = [...dates].sort().at(-1) ?? asOfDate;
  return monthEndOf(latest);
}

function plural(count: number, one: string, many: string): string {
  return count === 1 ? one : many;
}

function pushBlocker(blockers: string[], present: boolean, message: string): void {
  if (present) blockers.push(message);
}

function collectBlockers(
  selectedThrough: string,
  exceptions: CloseExceptionReport,
  forensic: readonly PeriodCloseForensicItem[],
  rounding: readonly PeriodCloseRoundingItem[],
): string[] {
  const blockers: string[] = [];
  const late = exceptions.lateBackdatedEntries.filter((row) => row.effectiveDate <= selectedThrough);
  pushBlocker(blockers, late.length > 0, `${String(late.length)} late backdated ${plural(late.length, 'entry', 'entries')} whose transaction date and recorded date cross a month-end or year-end`);
  pushBlocker(blockers, exceptions.unclosedPriorYears.length > 0, `Unclosed prior ${plural(exceptions.unclosedPriorYears.length, 'year', 'years')}: ${exceptions.unclosedPriorYears.map((y) => y.year).join(', ')}`);
  pushBlocker(blockers, exceptions.missingSupportPackets.length > 0, `${String(exceptions.missingSupportPackets.length)} posted packet(s) missing source support`);
  pushBlocker(blockers, exceptions.postFilingDrift.length > 0, `${String(exceptions.postFilingDrift.length)} post-filing drift ${plural(exceptions.postFilingDrift.length, 'entry', 'entries')}`);
  pushBlocker(blockers, exceptions.retainedEarningsDeltaCents !== '0', `Retained earnings moved by ${formatMoney(BigInt(exceptions.retainedEarningsDeltaCents))} after the last close snapshot`);
  pushBlocker(blockers, forensic.length > 0, `${String(forensic.length)} unresolved forensic ${plural(forensic.length, 'finding', 'findings')}`);
  const roundingBlockers = rounding.filter((row) => row.tag === 'CPA_EXCEPTION');
  pushBlocker(blockers, roundingBlockers.length > 0, `${String(roundingBlockers.length)} rounding CPA_EXCEPTION${roundingBlockers.length === 1 ? '' : 's'}`);
  return blockers;
}

function forensicItems(findings: ReturnType<typeof runForensicScan>['findings']): PeriodCloseForensicItem[] {
  return findings.map((finding) => ({
    id: finding.id,
    kind: finding.kind,
    account: finding.account,
    summary: finding.summary,
    varianceCents: finding.varianceCents.toString(),
    varianceLabel: formatMoney(finding.varianceCents),
  }));
}

function roundingItems(rounding: ReturnType<typeof runForensicScan>['rounding']): PeriodCloseRoundingItem[] {
  return rounding
    .filter((row) => row.tag !== 'TIED')
    .map((row) => ({
      tag: row.tag,
      auditNote: row.auditNote,
      deltaCents: row.deltaCents.toString(),
    }));
}

/**
 * Build the pre-close review for a CPA-selected through-date.
 * `autoRollover` is always false: January 1 never closes a period by itself.
 */
export function buildPeriodCloseReview(
  books: Books,
  input: { readonly throughDate?: string; readonly taxYear?: number } = {},
): PeriodCloseReview {
  const exceptions = books.closeExceptions();
  const asOfDate = isoDate(exceptions.asOfRecordedAt.slice(0, 10), 'recorded_at date');
  const dates = postedDates(books);
  const selectedThrough = input.throughDate === undefined || input.throughDate.trim() === ''
    ? defaultThroughDate(dates, asOfDate)
    : isoDate(input.throughDate, 'throughDate');
  if (input.taxYear !== undefined) assertTaxYear(input.taxYear);
  const taxYear = assertTaxYear(Number(selectedThrough.slice(0, 4)));
  const lock = books.periodLock();
  const scan = runForensicScan(books, {
    taxYear,
    fromDate: `${selectedThrough.slice(0, 4)}-01-01`,
    asOfDate: selectedThrough,
  });
  const forensicFindings = forensicItems(scan.findings);
  const rounding = roundingItems(scan.rounding);
  const blockers = collectBlockers(selectedThrough, exceptions, forensicFindings, rounding);
  return {
    asOfRecordedAt: exceptions.asOfRecordedAt,
    selectedThrough,
    lock,
    periods: buildPeriodOptions(dates, asOfDate, lock.closedThrough),
    exceptions,
    forensicFindings,
    rounding,
    blockers,
    blockerCount: blockers.length,
    autoRollover: false,
  };
}

function csvRow(cells: readonly string[]): string {
  return cells.map((cell) => escapeCsvCell(cell)).join(',');
}

/** Spreadsheet-safe CSV of the pre-close exception packet (FM-016). */
export function periodCloseReviewCsv(review: PeriodCloseReview): string {
  const lines = [
    csvRow(['section', 'id', 'date', 'recorded_at', 'detail', 'amount']),
    csvRow(['lock', review.lock.closedThrough ?? 'open', review.selectedThrough, review.asOfRecordedAt, 'auto-rollover disabled', '']),
  ];
  for (const row of review.exceptions.lateBackdatedEntries) {
    lines.push(csvRow(['late_backdate', String(row.entryId), row.effectiveDate, row.recordedAt, row.memo, row.amountCents]));
  }
  for (const finding of review.forensicFindings) {
    lines.push(csvRow(['forensic', finding.id, review.selectedThrough, review.asOfRecordedAt, finding.summary, finding.varianceCents]));
  }
  for (const row of review.rounding) {
    lines.push(csvRow(['rounding', row.tag, review.selectedThrough, review.asOfRecordedAt, row.auditNote, row.deltaCents]));
  }
  for (const event of review.lock.history) {
    lines.push(csvRow(['lock_history', event.action, event.throughDate, event.at, historyDetail(event), '']));
  }
  return `${lines.join('\n')}\n`;
}

function historyDetail(event: PeriodLockEvent): string {
  const seat = event.seatId === null ? 'no-seat' : event.seatId;
  return `${event.by} seat:${seat} ${event.reason}`;
}
