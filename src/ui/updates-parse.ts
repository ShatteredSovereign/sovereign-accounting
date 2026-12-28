/**
 * Parse update metadata from the Infinite Systems endpoint or GitHub Releases.
 */

export interface LatestReleaseInfo {
  readonly latestVersion: string;
  readonly latestTag: string;
  readonly downloadUrl: string | null;
  readonly sha256: string | null;
  readonly releaseNotesUrl: string | null;
}

/** GitHub installer release plus optional checksum file location. */
export interface GithubInstallerRelease extends LatestReleaseInfo {
  readonly sumsUrl: string | null;
  readonly assetName: string | null;
}

const INSTALLER_TAG = /^installer-v/;
const SHA256_HEX = /^[0-9a-f]{64}$/i;
const SUMS_LINE = /^([0-9a-fA-F]{64})\s+\*?(.+)$/;

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function str(rec: Record<string, unknown>, ...keys: string[]): string | null {
  for (const key of keys) {
    const value = rec[key];
    if (typeof value === 'string' && value.trim() !== '') return value.trim();
  }
  return null;
}

function parseJson(body: string): unknown {
  try {
    return JSON.parse(body) as unknown;
  } catch {
    return null;
  }
}

function normalizeSha(value: string | null): string | null {
  if (value === null) return null;
  const hex = value.toLowerCase().replace(/^sha256:/, '');
  return SHA256_HEX.test(hex) ? hex : null;
}

function tagFrom(version: string | null, tag: string | null): { version: string; tag: string } | null {
  if (tag !== null && INSTALLER_TAG.test(tag)) {
    return { tag, version: version ?? tag.slice('installer-v'.length) };
  }
  if (version !== null) return { version, tag: tag ?? `installer-v${version}` };
  if (tag !== null) return { version: tag, tag };
  return null;
}

function latestRecord(rec: Record<string, unknown>): Record<string, unknown> {
  return asRecord(rec['latest']) ?? asRecord(rec['release']) ?? rec;
}

/** Parses the Infinite Systems `/api/updates/latest` JSON body. */
export function parseUpdatesLatestJson(body: string): LatestReleaseInfo | null {
  const rec = asRecord(parseJson(body));
  if (rec === null) return null;
  const latest = latestRecord(rec);
  const ids = tagFrom(
    str(latest, 'latestVersion', 'version', 'appVersion'),
    str(latest, 'latestTag', 'tag', 'tag_name', 'installerTag'),
  );
  if (ids === null) return null;
  return {
    latestVersion: ids.version,
    latestTag: ids.tag,
    downloadUrl: str(latest, 'downloadUrl', 'installerUrl', 'url', 'browser_download_url'),
    sha256: normalizeSha(str(latest, 'sha256', 'sha256sum', 'digest')),
    releaseNotesUrl: str(latest, 'releaseNotesUrl', 'notesUrl', 'html_url', 'htmlUrl'),
  };
}

function assetRecords(release: Record<string, unknown>): Record<string, unknown>[] {
  const assets = release['assets'];
  if (!Array.isArray(assets)) return [];
  return assets.map(asRecord).filter((row): row is Record<string, unknown> => row !== null);
}

function findAsset(assets: readonly Record<string, unknown>[], pred: (name: string) => boolean): Record<string, unknown> | null {
  return assets.find((asset) => pred(str(asset, 'name') ?? '')) ?? null;
}

function githubReleaseList(parsed: unknown): unknown[] {
  return Array.isArray(parsed) ? parsed : [parsed];
}

function installerReleaseFrom(rec: Record<string, unknown>): GithubInstallerRelease | null {
  if (rec['draft'] === true) return null;
  const tag = str(rec, 'tag_name', 'tag');
  if (tag === null || !INSTALLER_TAG.test(tag)) return null;
  const assets = assetRecords(rec);
  const exe = findAsset(assets, (name) => name.toLowerCase().endsWith('.exe'));
  const sums = findAsset(assets, (name) => name === 'SHA256SUMS.txt');
  return {
    latestVersion: tag.slice('installer-v'.length),
    latestTag: tag,
    downloadUrl: exe === null ? null : str(exe, 'browser_download_url', 'url'),
    sha256: exe === null ? null : normalizeSha(str(exe, 'digest')),
    releaseNotesUrl: str(rec, 'html_url'),
    sumsUrl: sums === null ? null : str(sums, 'browser_download_url'),
    assetName: exe === null ? null : str(exe, 'name'),
  };
}

/** Picks the newest `installer-v*` GitHub release from a releases API payload. */
export function parseGithubInstallerRelease(body: string): GithubInstallerRelease | null {
  for (const item of githubReleaseList(parseJson(body))) {
    const rec = asRecord(item);
    if (rec === null) continue;
    const parsed = installerReleaseFrom(rec);
    if (parsed !== null) return parsed;
  }
  return null;
}

/** Reads a SHA-256 for `fileName` from a SHA256SUMS.txt body. */
export function sha256FromSumsFile(text: string, fileName: string): string | null {
  for (const line of text.split(/\r?\n/)) {
    const match = SUMS_LINE.exec(line.trim());
    if (match?.[1] !== undefined && match[2]?.trim() === fileName) return match[1].toLowerCase();
  }
  return null;
}
