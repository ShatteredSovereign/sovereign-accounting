/**
 * Per-account versioning rule: which releases a signed license may install.
 */
import { isIsoDate, parseSemver, type SemverParts } from './license-dates.ts';

export type PaidLicenseType = 'perpetual_snapshot' | 'subscription';
export type LicenseType = 'community' | PaidLicenseType;
export type EntitlementTier = 'free' | 'core' | 'standard' | 'complex' | 'full_practice';

/** Versioning entitlement embedded in (or derived from) a signed license key. */
export interface VersionEntitlement {
  readonly license_type: PaidLicenseType;
  /** Last release date covered by the license, or null when unbounded. */
  readonly entitled_through: string | null;
  /** `major.minor` branch that keeps receiving critical patches, or null. */
  readonly snapshot_branch: string | null;
  /** Explicit critical patch versions; when absent, patch releases (> 0) on the branch qualify. */
  readonly critical_patches?: readonly string[];
}

function onSnapshotBranch(parts: SemverParts, ent: VersionEntitlement): boolean {
  return ent.snapshot_branch !== null && parts.branch === ent.snapshot_branch;
}

function isCriticalPatch(releaseSemver: string, parts: SemverParts, ent: VersionEntitlement): boolean {
  if (!onSnapshotBranch(parts, ent)) return false;
  const listed = ent.critical_patches;
  if (listed !== undefined) return listed.includes(releaseSemver.trim().replace(/^v/, ''));
  return parts.patch > 0;
}

function withinEntitlement(releaseDate: string, ent: VersionEntitlement): boolean | null {
  const through = ent.entitled_through;
  if (through === null) return ent.license_type === 'subscription';
  if (!isIsoDate(through)) return null;
  return releaseDate <= through;
}

/**
 * Decides whether a release may be installed under an entitlement: releases dated on or
 * before `entitled_through` are allowed, plus critical patch releases on the same
 * `snapshot_branch` (`major.minor`). A subscription with no `entitled_through` is unbounded.
 * Malformed dates or versions fail closed.
 */
export function isVersionEntitled(releaseDate: string, releaseSemver: string, entitlement: VersionEntitlement): boolean {
  const parts = parseSemver(releaseSemver);
  if (parts === null || !isIsoDate(releaseDate)) return false;
  const within = withinEntitlement(releaseDate, entitlement);
  if (within === null) return false;
  return within || isCriticalPatch(releaseSemver, parts, entitlement);
}
