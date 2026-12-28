/**
 * Entry-time date guardrails: compare accounting effective_date with immutable
 * recorded_at. Pure calendar arithmetic; no floats and no clock reads.
 */
import { fail } from './errors.ts';
import { isoDate } from './validate.ts';

/** Default grace window, in whole days, before a backdated entry needs confirmation. */
export const DEFAULT_BACKDATE_GRACE_DAYS = 7;
/** Future-dated entries more than this many days ahead are treated as likely typos. */
export const FUTURE_DATE_WARN_DAYS = 31;

/** One warning produced when effective_date and recorded_at disagree in a material way. */
export interface DateGuardrailWarning {
  readonly code: 'CROSS_MONTH_BACKDATE' | 'CROSS_YEAR_BACKDATE' | 'BEYOND_GRACE' | 'FUTURE_DATE' | 'WRONG_YEAR';
  readonly message: string;
}

/** Result of comparing one entry date with the system recording timestamp. */
export interface DateGuardrailResult {
  readonly effectiveDate: string;
  readonly recordedDate: string;
  readonly warnings: readonly DateGuardrailWarning[];
  readonly needsConfirmation: boolean;
}

/** Options controlling how strictly date guardrails refuse an unconfirmed entry. */
export interface CloseGuardrailOptions {
  /** When true, unconfirmed cross-period backdates and future-year typos are refused. Default false. */
  readonly strict?: boolean;
  /** Whole days after month-end during which a prior-month date is accepted without confirmation. */
  readonly graceDays?: number;
}

const MS_PER_DAY = 86_400_000;

function utcDayNumber(iso: string): number {
  return Date.parse(`${iso}T00:00:00Z`) / MS_PER_DAY;
}

/** Whole calendar days from `from` to `to` (negative when `to` is earlier). */
export function daysBetween(from: string, to: string): number {
  return utcDayNumber(isoDate(to)) - utcDayNumber(isoDate(from));
}

/** First calendar day of the month after `date` (the default auto-reverse date). */
export function firstDayOfNextPeriod(date: string): string {
  const iso = isoDate(date);
  const year = Number(iso.slice(0, 4));
  const month = Number(iso.slice(5, 7));
  if (month === 12) return `${String(year + 1)}-01-01`;
  return `${String(year)}-${String(month + 1).padStart(2, '0')}-01`;
}

function recordedDateOf(recordedAt: string): string {
  if (recordedAt.length < 10) fail('INVALID_INPUT', 'recorded_at must be an ISO timestamp');
  return isoDate(recordedAt.slice(0, 10), 'recorded_at date');
}

function graceDaysOf(value: number | undefined): number {
  const graceDays = value ?? DEFAULT_BACKDATE_GRACE_DAYS;
  if (!Number.isInteger(graceDays) || graceDays < 0) {
    fail('INVALID_INPUT', 'graceDays must be a whole number of 0 or more');
  }
  return graceDays;
}

function needsDateConfirmation(warnings: readonly DateGuardrailWarning[]): boolean {
  return warnings.some((w) =>
    w.code === 'CROSS_MONTH_BACKDATE' || w.code === 'CROSS_YEAR_BACKDATE' || w.code === 'WRONG_YEAR' || w.code === 'BEYOND_GRACE',
  );
}

function pushBackdateWarnings(
  effectiveDate: string,
  recordedDate: string,
  graceDays: number,
  warnings: DateGuardrailWarning[],
): void {
  const age = daysBetween(effectiveDate, recordedDate);
  if (effectiveDate.slice(0, 7) !== recordedDate.slice(0, 7)) {
    warnings.push({
      code: 'CROSS_MONTH_BACKDATE',
      message: `entry date ${effectiveDate} is in a prior month relative to recorded date ${recordedDate}`,
    });
  }
  if (effectiveDate.slice(0, 4) !== recordedDate.slice(0, 4)) {
    warnings.push({
      code: 'CROSS_YEAR_BACKDATE',
      message: `entry date ${effectiveDate} is in a prior year relative to recorded date ${recordedDate}`,
    });
  }
  if (age > graceDays) {
    warnings.push({
      code: 'BEYOND_GRACE',
      message: `entry date ${effectiveDate} is ${String(age)} days before recorded date ${recordedDate}, beyond the ${String(graceDays)}-day grace window`,
    });
  }
}

function pushFutureWarnings(effectiveDate: string, recordedDate: string, warnings: DateGuardrailWarning[]): void {
  const ahead = daysBetween(recordedDate, effectiveDate);
  if (effectiveDate.slice(0, 4) !== recordedDate.slice(0, 4)) {
    warnings.push({
      code: 'WRONG_YEAR',
      message: `entry date ${effectiveDate} is in a different year from recorded date ${recordedDate}; check for a year typo`,
    });
  }
  if (ahead > FUTURE_DATE_WARN_DAYS) {
    warnings.push({
      code: 'FUTURE_DATE',
      message: `entry date ${effectiveDate} is ${String(ahead)} days after recorded date ${recordedDate}`,
    });
  }
}

/**
 * Compare an entry's accounting date with the immutable recording timestamp.
 * Cross-month, cross-year, beyond-grace and obvious future-year typos need confirmation.
 */
export function evaluateDateGuardrails(input: {
  readonly effectiveDate: string;
  readonly recordedAt: string;
  readonly graceDays?: number;
}): DateGuardrailResult {
  const effectiveDate = isoDate(input.effectiveDate, 'effective_date');
  const recordedDate = recordedDateOf(input.recordedAt);
  const graceDays = graceDaysOf(input.graceDays);
  const warnings: DateGuardrailWarning[] = [];
  if (effectiveDate < recordedDate) pushBackdateWarnings(effectiveDate, recordedDate, graceDays, warnings);
  if (effectiveDate > recordedDate) pushFutureWarnings(effectiveDate, recordedDate, warnings);
  return { effectiveDate, recordedDate, warnings, needsConfirmation: needsDateConfirmation(warnings) };
}

/** Refuse when strict mode is on and a material date warning was not confirmed. */
export function assertDateGuardrailsConfirmed(
  result: DateGuardrailResult,
  input: { readonly strict: boolean; readonly confirmBackdate: boolean },
): void {
  if (!input.strict || !result.needsConfirmation || input.confirmBackdate) return;
  fail(
    'NOT_ALLOWED',
    `entry date ${result.effectiveDate} needs explicit confirmation against recorded date ${result.recordedDate}: ${result.warnings.map((w) => w.message).join('; ')}`,
  );
}
