/**
 * Input checks shared by every write path. Identifiers (handles, account numbers) are ASCII only
 * so two values that look the same on screen are always the same bytes. Free text (names, memos)
 * may be any language, but control characters are refused and the text is NFC-normalised so the
 * hash of "café" does not depend on how it was typed.
 */
import { fail } from './errors.ts';

/** Validates a real calendar date in YYYY-MM-DD format. */
export function isoDate(value: unknown, label = 'date'): string {
  if (typeof value !== 'string' || !/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(value)) {
    fail('INVALID_INPUT', `${label} must look like 2025-01-31`);
  }
  const d = new Date(`${value}T00:00:00Z`);
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== value) {
    fail('INVALID_INPUT', `${label} is not a real calendar date: ${value}`);
  }
  return value;
}

/** Validates an ISO-8601 UTC timestamp string. */
export function isoTimestamp(value: string): string {
  if (!/^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]{1,3})?Z$/.test(value)) {
    fail('INVALID_INPUT', `clock returned a timestamp that is not ISO 8601 UTC: ${value}`);
  }
  return value;
}

/** Validates an ASCII actor handle. */
export function handle(value: unknown): string {
  if (typeof value !== 'string' || !/^[a-z0-9][a-z0-9._-]{0,63}$/.test(value)) {
    fail('INVALID_INPUT', 'handle must be 1-64 characters: lowercase a-z, 0-9, dot, dash or underscore, starting with a letter or digit');
  }
  return value;
}

/** Validates an ASCII account number. */
export function accountNumber(value: unknown): string {
  if (typeof value !== 'string' || !/^[0-9]{1,10}(-[0-9]{1,6})?$/.test(value)) {
    fail('INVALID_INPUT', `account number must be ASCII digits such as 1000 or 6100-01, got ${JSON.stringify(value)}`);
  }
  return value;
}

// C0 and C1 control characters, plus bidi overrides that can make text display out of order.
// eslint-disable-next-line no-control-regex -- matching control characters is the point
const FORBIDDEN = /[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/u;

/** Validates and NFC-normalizes a required free-text field with a max length. */
export function text(value: unknown, label: string, maxLength: number, allowEmpty = false): string {
  if (typeof value !== 'string') fail('INVALID_INPUT', `${label} must be text`);
  const v = value.normalize('NFC');
  if (!allowEmpty && v.trim() === '') fail('INVALID_INPUT', `${label} must not be empty`);
  if (v !== v.trim()) fail('INVALID_INPUT', `${label} must not start or end with spaces`);
  if (v.length > maxLength) fail('INVALID_INPUT', `${label} is longer than ${maxLength} characters`);
  if (FORBIDDEN.test(v)) fail('INVALID_INPUT', `${label} contains control or direction-override characters`);
  return v;
}

/** Validates and NFC-normalizes an optional free-text field, returning null when absent. */
export function optionalText(value: unknown, label: string, maxLength: number): string | null {
  return value === undefined || value === null ? null : text(value, label, maxLength);
}

/** Validates a positive safe integer. */
export function positiveInt(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) {
    fail('INVALID_INPUT', `${label} must be a whole number of 1 or more`);
  }
  return value;
}

/** Validates an optional positive safe integer, returning null when absent. */
export function optionalPositiveInt(value: unknown, label: string): number | null {
  return value === undefined || value === null ? null : positiveInt(value, label);
}
