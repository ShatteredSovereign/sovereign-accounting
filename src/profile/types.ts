/** Canonical sovereign.entity-profile.v1 types. Unknown fields are preserved. */

export const ENTITY_PROFILE_SCHEMA = 'sovereign.entity-profile.v1';
export const ENTITY_PROFILE_FILE = 'entity-profile.json';
export const MAX_ENTITY_PROFILE_BYTES = 65_536;

export type EntityProfileEntityType =
  | 'sole_prop'
  | 'single_member_llc'
  | 'partnership'
  | 's_corp'
  | 'c_corp'
  | 'nonprofit'
  | 'trust'
  | 'individual';

export type EntityProfileAccountingMethod = 'cash' | 'accrual' | 'hybrid';

/** JSON object used for a profile document or nested block. */
export type ProfileRecord = Record<string, unknown>;

/** True when value is a non-null, non-array object. */
export function isRecord(value: unknown): value is ProfileRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Deep-clones a JSON value. */
export function cloneJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

/** Tax identifiers stored on the canonical profile. */
export interface EntityProfileTaxIds {
  ein?: string;
  ssnLast4?: string;
  stateIds?: Record<string, string>;
  laRevenueAccount?: string;
  [extra: string]: unknown;
}

/** Postal address block. */
export interface EntityProfileAddress {
  line1?: string;
  line2?: string;
  city?: string;
  state?: string;
  postalCode?: string;
  country?: string;
  [extra: string]: unknown;
}

/** Canonical company identity shared across Sovereign Suite modules. */
export interface EntityProfile {
  schemaVersion: typeof ENTITY_PROFILE_SCHEMA;
  entityId: string;
  legalName: string;
  dbaName?: string;
  entityType: EntityProfileEntityType;
  taxIds: EntityProfileTaxIds;
  accountingMethod: EntityProfileAccountingMethod;
  fiscalYearEnd: string;
  address: EntityProfileAddress | string;
  contacts?: unknown;
  payroll?: unknown;
  salesTax?: unknown;
  taxReturn?: unknown;
  updatedAt: string;
  [extra: string]: unknown;
}

/** Display-safe profile with tax identifiers masked. */
export type MaskedEntityProfile = EntityProfile;
