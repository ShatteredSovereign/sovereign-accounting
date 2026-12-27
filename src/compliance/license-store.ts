/**
 * Offline Ed25519 Paid License Key Activation & Tamper-Evident Local Store.
 * Verifies SOV1.<payload>.<sig> keys completely offline with zero network calls,
 * never stores email or PII, re-verifies cryptographic signatures on every read,
 * and enforces the Infinite Systems LLC perpetual offline fallback guarantee.
 */
import { createHash, type KeyObject } from 'node:crypto';
import { existsSync, lstatSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { fail } from '../core/errors.ts';
import { ensureSafeDir, readJsonFileOrNull, writeJsonAtomic } from '../modules/fs-atomic.ts';
import { PERPETUAL_FALLBACK_NOTICE } from '../support/billing-links.ts';
import { isIsoDate } from '../support/license-dates.ts';
import { licenseSkuEntitlesAccounting } from '../support/product-entitlement.ts';
import {
  verifyLicenseEntitlement,
  type EntitlementTier,
  type LicenseType,
} from '../support/licensing.ts';

/** Persisted PII-free license activation file stored at <dataDir>/license-activation.json. */
export interface StoredLicenseActivation {
  readonly schemaVersion: '1.0.0';
  readonly licenseKey: string;
  readonly keyFingerprint: string;
  readonly tier: EntitlementTier;
  readonly licenseType: LicenseType;
  readonly entitledThrough: string | null;
  readonly snapshotBranch: string | null;
  readonly activatedAt: string;
  readonly perpetualFallbackGuaranteed: true;
}

/** Re-verified runtime license status returned to the local UI and CLI. */
export interface ActiveLicenseStatus {
  readonly status: 'community' | 'active' | 'perpetual-fallback' | 'tampered';
  readonly tier: EntitlementTier;
  readonly licenseType: LicenseType;
  readonly entitledThrough: string | null;
  readonly snapshotBranch: string | null;
  readonly keyFingerprint: string | null;
  readonly activatedAt: string | null;
  readonly perpetualFallbackGuaranteed: true;
  readonly notice: string;
}

const ACTIVATION_FILE = 'license-activation.json';
const FINGERPRINT_HEX_LEN = 16;

function computeKeyFingerprint(licenseKey: string): string {
  return createHash('sha256').update(licenseKey.trim(), 'utf8').digest('hex').slice(0, FINGERPRINT_HEX_LEN);
}

function communityStatus(notice: string): ActiveLicenseStatus {
  return {
    status: 'community',
    tier: 'free',
    licenseType: 'community',
    entitledThrough: null,
    snapshotBranch: null,
    keyFingerprint: null,
    activatedAt: null,
    perpetualFallbackGuaranteed: true,
    notice,
  };
}

function tamperedStatus(reason: string): ActiveLicenseStatus {
  return {
    status: 'tampered',
    tier: 'free',
    licenseType: 'community',
    entitledThrough: null,
    snapshotBranch: null,
    keyFingerprint: null,
    activatedAt: null,
    perpetualFallbackGuaranteed: true,
    notice: reason,
  };
}

/**
 * Verifies a signed Ed25519 SOV1 license key offline and persists the PII-free
 * activation record atomically to <dataDir>/license-activation.json.
 */
export function activateLicenseKey(
  dataDir: string,
  licenseKey: string,
  publicKey: string | KeyObject,
): StoredLicenseActivation {
  const trimmed = licenseKey.trim();
  if (trimmed === '') fail('INVALID_INPUT', 'License key must be a non-empty SOV1 string');
  const verified = verifyLicenseEntitlement(trimmed, publicKey);
  if (!verified.ok) {
    fail('NOT_ALLOWED', `Offline Ed25519 license verification failed: ${verified.reason}`);
  }
  if (!licenseSkuEntitlesAccounting(trimmed)) {
    fail('NOT_ALLOWED', 'Offline Ed25519 license verification failed: sku_not_entitled');
  }
  const safeDir = ensureSafeDir(dataDir);
  const record: StoredLicenseActivation = {
    schemaVersion: '1.0.0',
    licenseKey: trimmed,
    keyFingerprint: computeKeyFingerprint(trimmed),
    tier: verified.entitlement.tier,
    licenseType: verified.entitlement.license_type,
    entitledThrough: verified.entitlement.entitled_through,
    snapshotBranch: verified.entitlement.snapshot_branch,
    activatedAt: new Date().toISOString(),
    perpetualFallbackGuaranteed: true,
  };
  writeJsonAtomic(join(safeDir, ACTIVATION_FILE), record);
  return record;
}

function resolveTodayIso(todayIso: string | undefined): string {
  if (todayIso !== undefined && isIsoDate(todayIso)) return todayIso;
  return new Date().toISOString().slice(0, 10);
}

/**
 * Loads and cryptographically re-verifies the locally activated license key offline.
 * Fails closed to 'tampered' (tier: free) if the file or key signature was altered on disk.
 */
function readStoredFields(raw: unknown): { readonly licenseKey: string; readonly activatedAt: string | null } | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const key = typeof obj['licenseKey'] === 'string' ? obj['licenseKey'].trim() : '';
  if (key === '') return null;
  const activatedAt = typeof obj['activatedAt'] === 'string' ? obj['activatedAt'] : null;
  return { licenseKey: key, activatedAt };
}

function buildVerifiedStatus(
  fields: { readonly licenseKey: string; readonly activatedAt: string | null },
  ent: { readonly tier: EntitlementTier; readonly license_type: LicenseType; readonly entitled_through: string | null; readonly snapshot_branch: string | null },
  today: string,
): ActiveLicenseStatus {
  const lapsed = ent.entitled_through !== null && today > ent.entitled_through;
  const notice = lapsed
    ? `Update window ended (${ent.entitled_through}). Perpetual offline fallback remains active forever.`
    : PERPETUAL_FALLBACK_NOTICE;
  return {
    status: lapsed ? 'perpetual-fallback' : 'active',
    tier: ent.tier,
    licenseType: ent.license_type,
    entitledThrough: ent.entitled_through,
    snapshotBranch: ent.snapshot_branch,
    keyFingerprint: computeKeyFingerprint(fields.licenseKey),
    activatedAt: fields.activatedAt,
    perpetualFallbackGuaranteed: true,
    notice,
  };
}

/** Loads and cryptographically re-verifies the locally activated license key offline. */
export function getActiveLicenseStatus(
  dataDir: string,
  publicKey: string | KeyObject,
  todayIso?: string,
): ActiveLicenseStatus {
  const safeDir = ensureSafeDir(dataDir);
  const raw = readJsonFileOrNull(join(safeDir, ACTIVATION_FILE));
  if (raw === null) return communityStatus(PERPETUAL_FALLBACK_NOTICE);
  const fields = readStoredFields(raw);
  if (fields === null) {
    return tamperedStatus('Stored license activation record is malformed; re-activate with a valid SOV1 key.');
  }
  const verified = verifyLicenseEntitlement(fields.licenseKey, publicKey);
  if (!verified.ok) {
    return tamperedStatus(`Stored license key failed offline Ed25519 verification (${verified.reason}).`);
  }
  if (!licenseSkuEntitlesAccounting(fields.licenseKey)) {
    return tamperedStatus('Stored license key is not entitled for Sovereign Accounting.');
  }
  return buildVerifiedStatus(fields, verified.entitlement, resolveTodayIso(todayIso));
}

/** Clears the local license activation file safely (refusing symlinks) and returns community status. */
export function clearLicenseActivation(dataDir: string): ActiveLicenseStatus {
  const safeDir = ensureSafeDir(dataDir);
  const target = join(safeDir, ACTIVATION_FILE);
  if (existsSync(target)) {
    if (lstatSync(target).isSymbolicLink()) {
      fail('NOT_ALLOWED', `Refusing to delete symlinked license file: ${target}`);
    }
    unlinkSync(target);
  }
  return communityStatus(PERPETUAL_FALLBACK_NOTICE);
}
