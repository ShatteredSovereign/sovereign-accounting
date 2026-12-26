/**
 * Maps a signature-verified license payload to a PII-free entitlement.
 *
 * The signed payload carries the account email. It is deliberately never copied
 * into the returned entitlement, so nothing downstream can print it.
 */
import { isIsoDate, parseSemver } from './license-dates.ts';
import type { EntitlementTier, PaidLicenseType, VersionEntitlement } from './entitlement-rules.ts';

const MAX_TEXT_FIELD = 254;
const SNAPSHOT_BRANCH = /^\d{1,6}\.\d{1,6}$/;
const MS_PER_SECOND = 1000;
const MAX_CRITICAL_PATCHES = 256;

/** Verified, PII-free view of a license key. */
export interface LicenseEntitlement extends VersionEntitlement {
  readonly tier: EntitlementTier;
}

const TIER_ALIASES: ReadonlyMap<string, EntitlementTier> = new Map<string, EntitlementTier>([
  ['free', 'free'],
  ['core', 'core'],
  ['standard', 'standard'],
  ['complex', 'complex'],
  ['full_practice', 'full_practice'],
  ['full-practice', 'full_practice'],
  ['personal', 'core'],
  ['solo', 'standard'],
  ['small-firm', 'complex'],
  ['multi-preparer', 'full_practice'],
]);

type Payload = Record<string, unknown>;

function field(record: Payload, name: string): unknown {
  return Object.hasOwn(record, name) ? record[name] : undefined;
}

function isBoundedText(value: unknown): boolean {
  return typeof value === 'string' && value.length <= MAX_TEXT_FIELD;
}

function isSeconds(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function secondsToIsoDate(seconds: number): string | null {
  const dt = new Date(seconds * MS_PER_SECOND);
  return Number.isFinite(dt.getTime()) ? dt.toISOString().slice(0, 10) : null;
}

function legacyShapeValid(p: Payload): boolean {
  const expires = field(p, 'expiresAt');
  const checks = [
    isBoundedText(field(p, 'licenseId')),
    isBoundedText(field(p, 'productSku')),
    isBoundedText(field(p, 'tier')),
    isSeconds(field(p, 'issuedAt')),
    expires === null || isSeconds(expires),
  ];
  return checks.every(Boolean);
}

function readLicenseType(p: Payload): PaidLicenseType | null {
  const declared = field(p, 'license_type');
  if (declared === 'perpetual_snapshot' || declared === 'subscription') return declared;
  if (declared !== undefined) return null;
  return field(p, 'expiresAt') === null ? 'perpetual_snapshot' : 'subscription';
}

function readEntitledThrough(p: Payload): string | null | undefined {
  const declared = field(p, 'entitled_through');
  if (declared !== undefined) return isIsoDate(declared) ? declared : undefined;
  const expires = field(p, 'expiresAt');
  if (!isSeconds(expires)) return null;
  return secondsToIsoDate(expires) ?? undefined;
}

function readSnapshotBranch(p: Payload): string | null | undefined {
  const declared = field(p, 'snapshot_branch');
  if (declared === undefined || declared === null) return null;
  return typeof declared === 'string' && SNAPSHOT_BRANCH.test(declared) ? declared : undefined;
}

function readCriticalPatches(p: Payload): readonly string[] | undefined {
  const declared = field(p, 'critical_patches');
  if (!Array.isArray(declared)) return undefined;
  return declared.filter((v): v is string => typeof v === 'string' && parseSemver(v) !== null).slice(0, MAX_CRITICAL_PATCHES);
}

function readTier(p: Payload): EntitlementTier {
  const tier = field(p, 'tier');
  if (typeof tier !== 'string') return 'core';
  return TIER_ALIASES.get(tier.trim().toLowerCase()) ?? 'core';
}

/** Builds the entitlement from a verified payload, or null when fields are invalid. */
export function toEntitlement(p: Payload): LicenseEntitlement | null {
  if (!legacyShapeValid(p)) return null;
  const licenseType = readLicenseType(p);
  const through = readEntitledThrough(p);
  const branch = readSnapshotBranch(p);
  if (licenseType === null || through === undefined || branch === undefined) return null;
  const critical = readCriticalPatches(p);
  const base = { license_type: licenseType, entitled_through: through, snapshot_branch: branch, tier: readTier(p) };
  return critical === undefined ? base : { ...base, critical_patches: critical };
}
