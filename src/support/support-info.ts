/**
 * Zero-PII, zero-network Support Info for user-initiated support emails.
 *
 * `getSupportInfo` reports only: app name, exact package version, short build SHA,
 * tax/rules pack version, entitlement tier, license type, entitled-through date and
 * OS platform/arch/Node version. It never reads usernames, hostnames, home
 * directories, working directories or client data, and it never opens a socket.
 */
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveBuildSha } from './build-sha.ts';
import { verifyLicenseEntitlement } from './licensing.ts';
import type { EntitlementTier, LicenseType } from './licensing.ts';
import type { LicenseEntitlement } from './license-payload.ts';
import { findPackageFacts } from './package-facts.ts';
import { readSmallFile } from './safe-files.ts';

/** The zero-PII Support Info record shown to users and pasted into support emails. */
export interface SupportInfo {
  readonly app: string;
  readonly version: string;
  readonly buildSha: string;
  readonly taxPackVersion: string;
  readonly entitlementTier: EntitlementTier;
  readonly licenseType: LicenseType;
  readonly entitledThrough: string | null;
  readonly osPlatform: string;
}

/** Optional inputs for `getSupportInfo`; unknown extra properties are ignored. */
export interface SupportInfoOptions {
  /** Tax/rules pack version for this app, or "n/a" when the app has none. */
  readonly taxPackVersion?: string;
  /** Signed SOV1 license key, when the user chose to include it. */
  readonly licenseKey?: string;
  /** Ed25519 public key that verifies `licenseKey`. */
  readonly publicKey?: string;
  /** Short build SHA override (tests, packaged builds). */
  readonly buildSha?: string;
  /** Directory to start the package.json lookup from; defaults to this module's directory. */
  readonly packageRoot?: string;
}

export const SUPPORT_EMAIL = 'support@infinitesystems.org';
const MAX_LICENSE_FILE_BYTES = 8 * 1024;
const SAFE_PACK = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,31}$/;

const MODULE_DIR = dirname(fileURLToPath(import.meta.url));

function platformToken(value: string): string {
  return /^[A-Za-z0-9_]{1,32}$/.test(value) ? value : 'unknown';
}

/** `<platform> <arch> node <version>`: no username, hostname, or path. */
export function describeOsPlatform(): string {
  const node = /^\d{1,4}\.\d{1,4}\.\d{1,4}$/.test(process.versions.node) ? process.versions.node : 'unknown';
  return `${platformToken(process.platform)} ${platformToken(process.arch)} node ${node}`;
}

function nonEmpty(value: string | undefined): value is string {
  return typeof value === 'string' && value.trim() !== '';
}

function resolveEntitlement(options: SupportInfoOptions): LicenseEntitlement | null {
  const key = options.licenseKey;
  const publicKey = options.publicKey;
  if (!nonEmpty(key) || !nonEmpty(publicKey)) return null;
  const result = verifyLicenseEntitlement(key, publicKey);
  return result.ok ? result.entitlement : null;
}

function entitlementFields(ent: LicenseEntitlement | null): Pick<SupportInfo, 'entitlementTier' | 'licenseType' | 'entitledThrough'> {
  if (ent === null) return { entitlementTier: 'free', licenseType: 'community', entitledThrough: null };
  return { entitlementTier: ent.tier, licenseType: ent.license_type, entitledThrough: ent.entitled_through };
}

function safePack(value: string | undefined): string {
  const pack = value ?? 'n/a';
  return SAFE_PACK.test(pack) ? pack : 'n/a';
}

/**
 * Builds the deterministic Support Info record. Extra properties on `options`
 * (for example caller context that holds paths or client data) are ignored.
 */
export function getSupportInfo(options: SupportInfoOptions = {}): SupportInfo {
  const pkg = findPackageFacts(options.packageRoot ?? MODULE_DIR);
  const ent = resolveEntitlement(options);
  return {
    app: pkg.name,
    version: pkg.version,
    buildSha: resolveBuildSha(options.buildSha, pkg.root),
    taxPackVersion: safePack(options.taxPackVersion),
    ...entitlementFields(ent),
    osPlatform: describeOsPlatform(),
  };
}

const SUPPORT_FIELDS: readonly (keyof SupportInfo)[] = [
  'app',
  'version',
  'buildSha',
  'taxPackVersion',
  'entitlementTier',
  'licenseType',
  'entitledThrough',
  'osPlatform',
];

/** Plain-text, copyable Support Info header built only from the whitelisted fields. */
export function formatSupportInfoText(info: SupportInfo): string {
  const lines = SUPPORT_FIELDS.map((k) => `${k}: ${info[k] ?? 'null'}`);
  return ['--- Sovereign Support Info (zero PII) ---', ...lines, '--- end Support Info ---'].join('\n');
}

/** JSON Support Info containing only the whitelisted fields, in a fixed order. */
export function formatSupportInfoJson(info: SupportInfo): string {
  const out: Record<string, string | null> = {};
  for (const k of SUPPORT_FIELDS) out[k] = info[k];
  return JSON.stringify(out, null, 2);
}

/** `mailto:` link to support whose subject and body carry only the Support Info header. */
export function buildSupportMailto(info: SupportInfo): string {
  const subject = `Support Info: ${info.app} ${info.version}`;
  const body = formatSupportInfoText(info);
  return `mailto:${SUPPORT_EMAIL}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
}

/** Reads a license key file the user named explicitly; returns undefined when unreadable or oversized. */
export function readLicenseKeyFile(path: string): string | undefined {
  const text = readSmallFile(path, MAX_LICENSE_FILE_BYTES);
  return text === null ? undefined : text.trim();
}
