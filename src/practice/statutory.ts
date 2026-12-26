/**
 * Pure US federal statutory tax deadline & extension date calculator and validators (FM-026, FM-029).
 * Computes deterministic UTC calendar dates with weekend roll-forward to Monday.
 */
import { fail } from '../core/errors.ts';
import { assertVisibleText } from '../signing/helpers.ts';
import type {
  EntityReturnType,
  EsignDocumentKind,
  EsignSignerRole,
  ExtensionFormType,
  ReturnWorkflowStatus,
} from './types.ts';

const MIN_TAX_YEAR = 2000;
const MAX_TAX_YEAR = 2100;
const ISO_DATE_RE = /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/;
const STATE_CODE_RE = /^[A-Z]{2}$/;

const VALID_ENTITY_TYPES: ReadonlySet<string> = new Set<EntityReturnType>([
  'form_1040',
  'form_1120',
  'form_1120s',
  'form_1065',
]);

const VALID_STATUSES: ReadonlySet<string> = new Set<ReturnWorkflowStatus>([
  'not-started',
  'awaiting-docs',
  'in-prep',
  'partner-review',
  'extended',
  'filed',
]);

const VALID_DOC_KINDS: ReadonlySet<string> = new Set<EsignDocumentKind>([
  'form_8879',
  'engagement_letter',
]);

const VALID_SIGNER_ROLES: ReadonlySet<string> = new Set<EsignSignerRole>([
  'taxpayer',
  'spouse',
  'partner',
  'officer',
]);

interface StatutoryRule {
  readonly extensionForm: ExtensionFormType;
  readonly dueMonth: number;
  readonly dueDay: number;
  readonly extMonth: number;
  readonly extDay: number;
}

const STATUTORY_RULES: ReadonlyMap<EntityReturnType, StatutoryRule> = new Map([
  ['form_1040', { extensionForm: 'form_4868', dueMonth: 4, dueDay: 15, extMonth: 10, extDay: 15 }],
  ['form_1120', { extensionForm: 'form_7004', dueMonth: 4, dueDay: 15, extMonth: 10, extDay: 15 }],
  ['form_1120s', { extensionForm: 'form_7004', dueMonth: 3, dueDay: 15, extMonth: 9, extDay: 15 }],
  ['form_1065', { extensionForm: 'form_7004', dueMonth: 3, dueDay: 15, extMonth: 9, extDay: 15 }],
]);

/** Computed federal statutory due dates and extension form for a tax year + entity type. */
export interface StatutoryDeadlineDates {
  readonly extensionForm: ExtensionFormType;
  readonly federalDueDate: string;
  readonly extendedDueDate: string;
}

/** Returns true when value is a supported EntityReturnType. */
export function isEntityReturnType(value: unknown): value is EntityReturnType {
  return typeof value === 'string' && VALID_ENTITY_TYPES.has(value);
}

/** Returns true when value is a supported ReturnWorkflowStatus. */
export function isReturnWorkflowStatus(value: unknown): value is ReturnWorkflowStatus {
  return typeof value === 'string' && VALID_STATUSES.has(value);
}

/** Returns true when value is a supported EsignDocumentKind. */
export function isEsignDocumentKind(value: unknown): value is EsignDocumentKind {
  return typeof value === 'string' && VALID_DOC_KINDS.has(value);
}

/** Returns true when value is a supported EsignSignerRole. */
export function isEsignSignerRole(value: unknown): value is EsignSignerRole {
  return typeof value === 'string' && VALID_SIGNER_ROLES.has(value);
}

/** Validates tax year as a finite integer within [2000, 2100] (FM-029). */
export function assertValidTaxYear(taxYear: number): number {
  if (!Number.isInteger(taxYear) || taxYear < MIN_TAX_YEAR || taxYear > MAX_TAX_YEAR) {
    fail('INVALID_INPUT', `taxYear must be an integer between ${MIN_TAX_YEAR} and ${MAX_TAX_YEAR}`);
  }
  return taxYear;
}

/** Validates an ISO calendar date string (YYYY-MM-DD). */
export function assertIsoDate(value: string, label: string): string {
  const clean = assertVisibleText(value.trim(), label);
  if (!ISO_DATE_RE.test(clean)) {
    fail('INVALID_INPUT', `${label} must be a valid YYYY-MM-DD date`);
  }
  const ms = Date.parse(`${clean}T00:00:00.000Z`);
  if (!Number.isFinite(ms)) {
    fail('INVALID_INPUT', `${label} is not a valid calendar date`);
  }
  const roundTrip = new Date(ms).toISOString().slice(0, 10);
  if (roundTrip !== clean) {
    fail('INVALID_INPUT', `${label} is not a valid calendar date`);
  }
  return clean;
}

/** Validates an optional 2-letter US state code (returns empty string if omitted). */
export function normalizeStateCode(value: string | undefined): string {
  if (value === undefined) return '';
  const clean = assertVisibleText(value.trim().toUpperCase(), 'stateCode');
  if (clean.length === 0) return '';
  if (!STATE_CODE_RE.test(clean)) {
    fail('INVALID_INPUT', 'stateCode must be a 2-letter US state code (e.g. LA, TX)');
  }
  return clean;
}

function adjustWeekendUtc(year: number, month: number, day: number): string {
  const date = new Date(Date.UTC(year, month - 1, day));
  const dow = date.getUTCDay();
  if (dow === 6) date.setUTCDate(date.getUTCDate() + 2);
  if (dow === 0) date.setUTCDate(date.getUTCDate() + 1);
  return date.toISOString().slice(0, 10);
}

/** Computes federal statutory return due date, extension form, and extended due date. */
export function computeStatutoryDates(
  taxYear: number,
  entityType: EntityReturnType,
): StatutoryDeadlineDates {
  const validYear = assertValidTaxYear(taxYear);
  const rule = STATUTORY_RULES.get(entityType);
  if (!rule) fail('INVALID_INPUT', `Unsupported entityType: ${entityType}`);
  const filingYear = validYear + 1;
  return {
    extensionForm: rule.extensionForm,
    federalDueDate: adjustWeekendUtc(filingYear, rule.dueMonth, rule.dueDay),
    extendedDueDate: adjustWeekendUtc(filingYear, rule.extMonth, rule.extDay),
  };
}
