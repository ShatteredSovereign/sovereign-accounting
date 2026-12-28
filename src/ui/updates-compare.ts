/**
 * Compare installed vs latest installer tags and semantic versions.
 */

const INSTALLER_TAG = /^installer-v(.+)$/;
const SEMVER = /^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$/;

/** Extracts a comparable version from `installer-vX.Y.Z` or a bare version. */
export function versionFromReleaseId(id: string): string {
  const trimmed = id.trim();
  const tagged = INSTALLER_TAG.exec(trimmed);
  return tagged?.[1] !== undefined && tagged[1] !== '' ? tagged[1] : trimmed;
}

function parseTriple(text: string): readonly [number, number, number] | null {
  const match = SEMVER.exec(text);
  if (match === null) return null;
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

function compareLoose(a: string, b: string): number {
  const left = parseTriple(versionFromReleaseId(a));
  const right = parseTriple(versionFromReleaseId(b));
  if (left !== null && right !== null) {
    if (left[0] !== right[0]) return left[0] - right[0];
    if (left[1] !== right[1]) return left[1] - right[1];
    return left[2] - right[2];
  }
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

/**
 * True when latest is newer than installed. Installer tags win when both sides have them
 * so installer-v0.2.1 is newer than installer-v0.2.0 even if package.json stayed 0.2.0.
 */
export function isNewerRelease(
  current: { readonly version: string; readonly tag: string },
  latest: { readonly version: string; readonly tag: string },
): boolean {
  if (current.tag !== '' && latest.tag !== '') {
    const tagOrder = compareLoose(current.tag, latest.tag);
    if (tagOrder !== 0) return tagOrder < 0;
  }
  return compareLoose(current.version, latest.version) < 0;
}
