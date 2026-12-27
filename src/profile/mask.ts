/**
 * Fail-closed PII masking for entity-profile CLI, UI, logs, and summaries.
 * EIN renders as XX-XXX1234. SSN / last-4 renders as ***-**-1234.
 */
import { cloneJson, isRecord } from './types.ts';
import type { EntityProfile, EntityProfileTaxIds, MaskedEntityProfile, ProfileRecord } from './types.ts';

const EIN_DIGITS = /^\d{9}$/;
const EIN_HYPHEN = /^\d{2}-\d{7}$/;
const SSN_HYPHEN = /^\d{3}-\d{2}-\d{4}$/;
const LAST4 = /^\d{4}$/;

function digitsOf(value: string): string {
  return value.replace(/\D/g, '');
}

function last4Of(value: string): string {
  const digits = digitsOf(value);
  return digits.length >= 4 ? digits.slice(-4) : 'XXXX';
}

function isEinShape(trimmed: string): boolean {
  return EIN_HYPHEN.test(trimmed) || EIN_DIGITS.test(trimmed);
}

/** Masks an EIN, SSN, last-4, or other tax identifier without echoing the raw value. */
export function maskTaxId(value: string): string {
  const trimmed = value.trim();
  if (trimmed === '') return '';
  if (LAST4.test(trimmed) || SSN_HYPHEN.test(trimmed)) return `***-**-${last4Of(trimmed)}`;
  if (isEinShape(trimmed)) return `XX-XXX${last4Of(trimmed)}`;
  return `****${last4Of(trimmed)}`;
}

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function maskStateIds(value: unknown): Record<string, string> | undefined {
  if (!isRecord(value)) return undefined;
  const out: Record<string, string> = {};
  for (const [key, item] of Object.entries(value)) {
    if (FORBIDDEN_KEYS.has(key)) continue;
    out[key] = typeof item === 'string' ? maskTaxId(item) : '****';
  }
  return out;
}

function maskTaxIds(taxIds: EntityProfileTaxIds): EntityProfileTaxIds {
  const out: EntityProfileTaxIds = { ...taxIds };
  if (typeof taxIds.ein === 'string') out.ein = maskTaxId(taxIds.ein);
  if (typeof taxIds.ssnLast4 === 'string') out.ssnLast4 = maskTaxId(taxIds.ssnLast4);
  if (taxIds.stateIds !== undefined) {
    const masked = maskStateIds(taxIds.stateIds);
    if (masked !== undefined) out.stateIds = masked;
  }
  if (typeof taxIds.laRevenueAccount === 'string') out.laRevenueAccount = maskTaxId(taxIds.laRevenueAccount);
  return out;
}

function maskUnknownTaxFields(record: ProfileRecord): void {
  for (const key of ['ein', 'tin', 'ssn'] as const) {
    const value = record[key];
    if (typeof value === 'string') record[key] = maskTaxId(value);
  }
}

/** Returns a display-safe copy of a validated entity profile. */
export function maskEntityProfile(profile: EntityProfile): MaskedEntityProfile {
  const masked = cloneJson(profile);
  masked.taxIds = maskTaxIds(profile.taxIds);
  maskUnknownTaxFields(masked);
  return masked;
}
