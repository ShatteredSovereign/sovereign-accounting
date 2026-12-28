/**
 * Manual Check for Updates. One user-initiated GET; GitHub Releases is the fallback
 * when the Infinite Systems endpoint is unreachable. Zero telemetry.
 */
import { readInstalledRelease, type InstalledRelease } from '../support/installed-release.ts';
import { DEFAULT_HTTP_TIMEOUT_MS, readTextLimited, timedRequest, type TimedFetcher } from './http-fetch.ts';
import { isNewerRelease } from './updates-compare.ts';
import {
  parseGithubInstallerRelease,
  parseUpdatesLatestJson,
  sha256FromSumsFile,
  type LatestReleaseInfo,
} from './updates-parse.ts';

export const DEFAULT_UPDATES_URL = 'https://infinitesystems.org/api/updates/latest';
export const DEFAULT_GITHUB_RELEASES_URL =
  'https://api.github.com/repos/ShatteredSovereign/sovereign-accounting/releases';

const USER_AGENT = 'sovereign-accounting-update-check';
const HTTP_OK = 200;

/** Result of POST /api/updates/check. */
export interface UpdateCheckResult {
  readonly status: 'up-to-date' | 'update-available' | 'offline-error';
  readonly currentVersion: string;
  readonly currentTag: string;
  readonly latestVersion: string | null;
  readonly latestTag: string | null;
  readonly updateAvailable: boolean;
  readonly downloadUrl: string | null;
  readonly sha256: string | null;
  readonly releaseNotesUrl: string | null;
  readonly telemetrySent: false;
  readonly message: string;
}

/** Options for {@link checkForAppUpdate}. */
export interface UpdateCheckOptions {
  readonly env?: NodeJS.ProcessEnv;
  readonly fetcher?: TimedFetcher;
  readonly timeoutMs?: number;
  readonly installed?: InstalledRelease;
}

function updatesUrl(env: NodeJS.ProcessEnv): string {
  const custom = env['SOVEREIGN_UPDATES_URL']?.trim() ?? '';
  return custom !== '' ? custom : DEFAULT_UPDATES_URL;
}

function githubUrl(env: NodeJS.ProcessEnv): string {
  const custom = env['SOVEREIGN_GITHUB_RELEASES_URL']?.trim() ?? '';
  return custom !== '' ? custom : DEFAULT_GITHUB_RELEASES_URL;
}

function offline(installed: InstalledRelease, message: string): UpdateCheckResult {
  return {
    status: 'offline-error',
    currentVersion: installed.version,
    currentTag: installed.tag,
    latestVersion: null,
    latestTag: null,
    updateAvailable: false,
    downloadUrl: null,
    sha256: null,
    releaseNotesUrl: null,
    telemetrySent: false,
    message,
  };
}

function compared(installed: InstalledRelease, latest: LatestReleaseInfo): UpdateCheckResult {
  const updateAvailable = isNewerRelease(
    { version: installed.version, tag: installed.tag },
    { version: latest.latestVersion, tag: latest.latestTag },
  );
  const status = updateAvailable ? 'update-available' : 'up-to-date';
  const message = updateAvailable
    ? `Update available: ${latest.latestTag}`
    : `Up to date on ${installed.tag}`;
  return {
    status,
    currentVersion: installed.version,
    currentTag: installed.tag,
    latestVersion: latest.latestVersion,
    latestTag: latest.latestTag,
    updateAvailable,
    downloadUrl: latest.downloadUrl,
    sha256: latest.sha256,
    releaseNotesUrl: latest.releaseNotesUrl,
    telemetrySent: false,
    message,
  };
}

async function getJson(
  url: string,
  options: UpdateCheckOptions,
  accept: string,
): Promise<{ ok: true; body: string } | { ok: false; error: string }> {
  try {
    const response = await timedRequest(url, {
      method: 'GET',
      headers: { accept, 'user-agent': USER_AGENT },
      timeoutMs: options.timeoutMs ?? DEFAULT_HTTP_TIMEOUT_MS,
      redirect: 'follow',
      ...(options.fetcher === undefined ? {} : { fetcher: options.fetcher }),
    });
    if (response.status !== HTTP_OK) return { ok: false, error: `HTTP ${String(response.status)}` };
    return { ok: true, body: await readTextLimited(response) };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'network error' };
  }
}

async function fillGithubSha(
  latest: LatestReleaseInfo & { readonly sumsUrl: string | null; readonly assetName: string | null },
  options: UpdateCheckOptions,
): Promise<LatestReleaseInfo> {
  if (latest.sha256 !== null || latest.sumsUrl === null || latest.assetName === null) return latest;
  const fetched = await getJson(latest.sumsUrl, options, 'text/plain');
  if (!fetched.ok) return latest;
  return { ...latest, sha256: sha256FromSumsFile(fetched.body, latest.assetName) };
}

async function fetchPrimary(options: UpdateCheckOptions, env: NodeJS.ProcessEnv): Promise<LatestReleaseInfo | { error: string }> {
  const fetched = await getJson(updatesUrl(env), options, 'application/json');
  if (!fetched.ok) return { error: fetched.error };
  const parsed = parseUpdatesLatestJson(fetched.body);
  return parsed ?? { error: 'update server returned an unexpected response' };
}

async function fetchGithub(options: UpdateCheckOptions, env: NodeJS.ProcessEnv): Promise<LatestReleaseInfo | { error: string }> {
  const fetched = await getJson(githubUrl(env), options, 'application/vnd.github+json');
  if (!fetched.ok) return { error: fetched.error };
  const parsed = parseGithubInstallerRelease(fetched.body);
  if (parsed === null) return { error: 'GitHub Releases had no installer-v* tag' };
  return fillGithubSha(parsed, options);
}

/**
 * Checks for a newer installer. Never throws. Makes a GET only when the user asks.
 */
export async function checkForAppUpdate(options: UpdateCheckOptions = {}): Promise<UpdateCheckResult> {
  const env = options.env ?? {};
  const installed = options.installed ?? readInstalledRelease({ env });
  const primary = await fetchPrimary(options, env);
  if (!('error' in primary)) return compared(installed, primary);
  const fallback = await fetchGithub(options, env);
  if (!('error' in fallback)) return compared(installed, fallback);
  return offline(
    installed,
    `Could not check for updates (${primary.error}; GitHub fallback: ${fallback.error}). You appear to be offline or the update servers are unreachable.`,
  );
}
