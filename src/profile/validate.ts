/** Validates and normalizes sovereign.entity-profile.v1 documents. */
import { fail, SaError } from '../core/errors.ts';
import { maskTaxId } from './mask.ts';
import {
  ENTITY_PROFILE_SCHEMA,
  MAX_ENTITY_PROFILE_BYTES,
  type EntityProfile,
  type EntityProfileAccountingMethod,
  type EntityProfileAddress,
  type EntityProfileEntityType,
  type EntityProfileTaxIds,
  type ProfileRecord,
  cloneJson,
  isRecord,
} from './types.ts';

const FORBIDDEN = new Set(['__proto__', 'constructor', 'prototype']);
const MAX_DEPTH = 32;

function rejectKey(key: string): void {
  if (FORBIDDEN.has(key)) fail('INVALID_INPUT', 'entity-profile contains a reserved key.');
}

function walk(value: unknown, depth: number): void {
  if (depth > MAX_DEPTH) fail('INVALID_INPUT', 'entity-profile is nested too deeply.');
  if (Array.isArray(value)) {
    for (const item of value) walk(item, depth + 1);
    return;
  }
  if (!isRecord(value)) return;
  for (const key of Object.keys(value)) {
    rejectKey(key);
    walk(value[key], depth + 1);
  }
}

/** Rejects null/non-object roots and prototype-pollution keys. */
export function assertSafeProfileRoot(value: unknown): ProfileRecord {
  if (!isRecord(value)) fail('INVALID_INPUT', 'entity-profile must be a JSON object.');
  walk(value, 0);
  return value;
}

const FISCAL_MD = /^(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const ENTITY_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;

const ENTITY_TYPES: ReadonlySet<string> = new Set([
  'sole_prop', 'single_member_llc', 'partnership', 's_corp', 'c_corp', 'nonprofit', 'trust', 'individual',
]);

const ENTITY_ALIASES: ReadonlyMap<string, EntityProfileEntityType> = new Map([
  ['smllc', 'single_member_llc'], ['llc', 'single_member_llc'], ['llc_single', 'single_member_llc'],
  ['single_member_llc', 'single_member_llc'], ['sole_proprietor', 'sole_prop'],
  ['s_corporation', 's_corp'], ['c_corporation', 'c_corp'],
]);

const METHODS: ReadonlySet<string> = new Set(['cash', 'accrual', 'hybrid']);

function textField(rec: ProfileRecord, key: string): string | undefined {
  const value = rec[key];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string') fail('INVALID_INPUT', `${key} must be a string.`);
  const trimmed = value.trim();
  return trimmed === '' ? undefined : trimmed;
}

function readSchema(rec: ProfileRecord): typeof ENTITY_PROFILE_SCHEMA {
  const schema = rec['schema'];
  const schemaVersion = rec['schemaVersion'];
  if (schema !== undefined && schemaVersion !== undefined && schema !== schemaVersion) {
    fail('INVALID_INPUT', 'schema and schemaVersion must match.');
  }
  const value = schemaVersion ?? schema;
  if (value !== ENTITY_PROFILE_SCHEMA) fail('SCHEMA', 'Only sovereign.entity-profile.v1 is supported.');
  return ENTITY_PROFILE_SCHEMA;
}

function readLegalName(rec: ProfileRecord): string {
  const name = textField(rec, 'legalName') ?? textField(rec, 'entityName');
  if (name === undefined) fail('INVALID_INPUT', 'legalName is required.');
  return name;
}

function readEntityId(rec: ProfileRecord, legalName: string): string {
  const id = textField(rec, 'entityId') ?? textField(rec, 'companyId') ?? textField(rec, 'clientId');
  if (id !== undefined) {
    if (!ENTITY_ID.test(id)) fail('INVALID_INPUT', 'entityId is invalid.');
    return id;
  }
  return legalName.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'entity';
}

function readEntityType(rec: ProfileRecord): EntityProfileEntityType {
  const raw = textField(rec, 'entityType');
  if (raw === undefined) return 'sole_prop';
  const token = raw.trim().toLowerCase().replaceAll(/[-\s]+/g, '_');
  if (ENTITY_TYPES.has(token)) return token as EntityProfileEntityType;
  const aliased = ENTITY_ALIASES.get(token);
  if (aliased !== undefined) return aliased;
  fail('INVALID_INPUT', `entityType is not a supported sovereign.entity-profile.v1 value: "${raw}"`);
}

function normalizeEin(raw: string): string {
  const trimmed = raw.trim();
  if (/^\d{2}-\d{7}$/.test(trimmed)) return trimmed;
  if (/^\d{9}$/.test(trimmed)) return `${trimmed.slice(0, 2)}-${trimmed.slice(2)}`;
  fail('INVALID_INPUT', `ein is invalid (${maskTaxId(trimmed)}).`);
}

function readTaxIds(rec: ProfileRecord): EntityProfileTaxIds {
  const nested = rec['taxIds'];
  const taxIds: EntityProfileTaxIds = isRecord(nested) ? { ...nested } : {};
  const einRaw = typeof taxIds.ein === 'string' ? taxIds.ein : textField(rec, 'ein') ?? textField(rec, 'tin');
  if (einRaw !== undefined) taxIds.ein = normalizeEin(einRaw);
  const last4 = typeof taxIds.ssnLast4 === 'string' ? taxIds.ssnLast4.trim() : undefined;
  if (last4 !== undefined) {
    if (!/^\d{4}$/.test(last4)) fail('INVALID_INPUT', `ssnLast4 is invalid (${maskTaxId(last4)}).`);
    taxIds.ssnLast4 = last4;
  }
  return taxIds;
}

function readMethod(rec: ProfileRecord): EntityProfileAccountingMethod {
  const raw = textField(rec, 'accountingMethod') ?? textField(rec, 'accountingBasis') ?? 'accrual';
  if (!METHODS.has(raw)) fail('INVALID_INPUT', 'accountingMethod must be cash, accrual, or hybrid.');
  return raw as EntityProfileAccountingMethod;
}

function readFiscalYearEnd(rec: ProfileRecord): string {
  const raw = textField(rec, 'fiscalYearEnd') ?? '12-31';
  if (FISCAL_MD.test(raw)) return raw;
  if (ISO_DATE.test(raw)) return raw.slice(5);
  fail('INVALID_INPUT', 'fiscalYearEnd must be MM-DD.');
}

function readAddress(rec: ProfileRecord): EntityProfileAddress | string {
  const raw = rec['address'];
  if (raw === undefined || raw === null) return {};
  if (typeof raw === 'string') return raw;
  if (isRecord(raw)) return { ...raw };
  fail('INVALID_INPUT', 'address must be a string or object.');
}

function readUpdatedAt(rec: ProfileRecord): string {
  const raw = textField(rec, 'updatedAt');
  if (raw === undefined) return '1970-01-01T00:00:00.000Z';
  return raw;
}

/** Parses and validates an entity profile, preserving unknown fields. */
export function parseEntityProfile(raw: unknown): EntityProfile {
  const rec = assertSafeProfileRoot(raw);
  const profile = cloneJson(rec) as EntityProfile;
  profile.schemaVersion = readSchema(rec);
  profile.legalName = readLegalName(rec);
  profile.entityId = readEntityId(rec, profile.legalName);
  const dba = textField(rec, 'dbaName') ?? textField(rec, 'dba');
  if (dba !== undefined) profile.dbaName = dba;
  profile.entityType = readEntityType(rec);
  profile.taxIds = readTaxIds(rec);
  profile.accountingMethod = readMethod(rec);
  profile.fiscalYearEnd = readFiscalYearEnd(rec);
  profile.address = readAddress(rec);
  profile.updatedAt = readUpdatedAt(rec);
  return profile;
}

/** Parses profile JSON text. */
export function parseEntityProfileText(text: string): EntityProfile {
  if (text.length > MAX_ENTITY_PROFILE_BYTES) {
    fail('INVALID_INPUT', `entity-profile exceeds ${String(MAX_ENTITY_PROFILE_BYTES)} bytes.`);
  }
  try {
    return parseEntityProfile(JSON.parse(text) as unknown);
  } catch (err) {
    if (err instanceof SaError) throw err;
    fail('INVALID_INPUT', 'entity-profile is not valid JSON.');
  }
}
