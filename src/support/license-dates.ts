/** Strict date and semver parsing shared by license entitlement checks. */

const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const SEMVER = /^v?(\d{1,6})\.(\d{1,6})\.(\d{1,6})(?:[-+][0-9A-Za-z.-]{0,64})?$/;

/** Parsed `major.minor` branch and patch number of a semantic version. */
export interface SemverParts {
  readonly branch: string;
  readonly patch: number;
}

/** True for a real calendar date written as YYYY-MM-DD. */
export function isIsoDate(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const m = ISO_DATE.exec(value);
  if (m === null) return false;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const dt = new Date(Date.UTC(y, mo - 1, d));
  const sameYear = dt.getUTCFullYear() === y;
  const sameMonth = dt.getUTCMonth() === mo - 1;
  return sameYear && sameMonth && dt.getUTCDate() === d;
}

/** Parses a semantic version, or returns null when malformed. */
export function parseSemver(value: unknown): SemverParts | null {
  if (typeof value !== 'string') return null;
  const m = SEMVER.exec(value.trim());
  if (m === null) return null;
  return { branch: `${String(Number(m[1]))}.${String(Number(m[2]))}`, patch: Number(m[3]) };
}
