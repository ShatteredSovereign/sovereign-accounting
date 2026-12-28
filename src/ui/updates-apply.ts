/**
 * Download a verified installer and, on Windows, launch it in upgrade mode.
 * Never writes to data/, setup.json, or license-activation.json.
 */
import { createHash } from 'node:crypto';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { launchInstaller } from '../intake/card-pdf.ts';
import { readInstalledRelease } from '../support/installed-release.ts';
import { readBytesLimited, timedRequest } from './http-fetch.ts';
import { checkForAppUpdate, type UpdateCheckOptions } from './updates-check.ts';

const DOWNLOAD_TIMEOUT_MS = 120_000;
const USER_AGENT = 'sovereign-accounting-update-apply';
const HTTP_OK = 200;
const INSTALLER_NAME = 'Sovereign-Suite-Setup.exe';

/** Result of POST /api/updates/apply. */
export interface UpdateApplyResult {
  readonly ok: boolean;
  readonly verified: boolean;
  readonly launched: boolean;
  readonly installerPath: string | null;
  readonly sha256: string | null;
  readonly instructions: string;
  readonly error?: string;
  readonly telemetrySent: false;
}

/** Options for {@link applyAppUpdate}. */
export interface UpdateApplyOptions extends UpdateCheckOptions {
  readonly downloadUrl?: string;
  readonly sha256?: string;
  readonly silent?: boolean;
  readonly dryRun?: boolean;
  readonly platform?: string;
  readonly spawnInstaller?: (exe: string, args: readonly string[]) => void;
}

function parseUrl(url: string): URL | null {
  try {
    return new URL(url);
  } catch {
    return null;
  }
}

function isLoopbackHttp(parsed: URL): boolean {
  return parsed.protocol === 'http:' && (parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost');
}

function isTrustedHttpsHost(host: string): boolean {
  if (host === 'github.com' || host === 'infinitesystems.org') return true;
  return host === 'objects.githubusercontent.com' || host.endsWith('.githubusercontent.com');
}

function matchesOverrideHost(host: string, env: NodeJS.ProcessEnv): boolean {
  for (const key of ['SOVEREIGN_UPDATES_URL', 'SOVEREIGN_GITHUB_RELEASES_URL'] as const) {
    const custom = parseUrl(env[key]?.trim() ?? '');
    if (custom !== null && custom.hostname.toLowerCase() === host) return true;
  }
  return false;
}

function allowedDownloadUrl(url: string, env: NodeJS.ProcessEnv): boolean {
  const parsed = parseUrl(url);
  if (parsed === null) return false;
  if (isLoopbackHttp(parsed)) return true;
  if (parsed.protocol !== 'https:') return false;
  const host = parsed.hostname.toLowerCase();
  return isTrustedHttpsHost(host) || matchesOverrideHost(host, env);
}

function sha256Hex(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex');
}

function fail(error: string, extra: Partial<UpdateApplyResult> = {}): UpdateApplyResult {
  return {
    ok: false,
    verified: false,
    launched: false,
    installerPath: extra.installerPath ?? null,
    sha256: extra.sha256 ?? null,
    instructions: extra.instructions ?? error,
    error,
    telemetrySent: false,
  };
}

function explicitTarget(options: UpdateApplyOptions): { downloadUrl: string; sha256: string | null } | null {
  const downloadUrl = options.downloadUrl?.trim() ?? '';
  if (downloadUrl === '') return null;
  return { downloadUrl, sha256: options.sha256?.trim().toLowerCase() ?? null };
}

async function resolveTarget(
  options: UpdateApplyOptions,
): Promise<{ downloadUrl: string; sha256: string | null } | { error: string }> {
  const explicit = explicitTarget(options);
  if (explicit !== null) return explicit;
  const checked = await checkForAppUpdate(options);
  if (checked.downloadUrl === null) {
    return { error: checked.status === 'offline-error' ? checked.message : 'No installer download URL is available.' };
  }
  return { downloadUrl: checked.downloadUrl, sha256: options.sha256?.trim().toLowerCase() ?? checked.sha256 };
}

function downloadError(err: unknown): string {
  return err instanceof Error ? err.message : 'download failed';
}

function downloadHost(responseUrl: string, fallback: string): string {
  return responseUrl !== '' ? responseUrl : fallback;
}

function downloadInit(options: UpdateApplyOptions): Parameters<typeof timedRequest>[1] {
  return {
    method: 'GET',
    headers: { accept: 'application/octet-stream', 'user-agent': USER_AGENT },
    timeoutMs: options.timeoutMs ?? DOWNLOAD_TIMEOUT_MS,
    redirect: 'follow',
    ...(options.fetcher === undefined ? {} : { fetcher: options.fetcher }),
  };
}

async function acceptDownload(
  response: Awaited<ReturnType<typeof timedRequest>>,
  url: string,
  env: NodeJS.ProcessEnv,
): Promise<{ bytes: Buffer } | { error: string }> {
  if (response.status !== HTTP_OK) return { error: `download failed with HTTP ${String(response.status)}` };
  if (!allowedDownloadUrl(downloadHost(response.url, url), env)) {
    return { error: 'refusing installer download from an unexpected host' };
  }
  return { bytes: await readBytesLimited(response) };
}

async function downloadInstaller(url: string, options: UpdateApplyOptions): Promise<{ bytes: Buffer } | { error: string }> {
  try {
    const response = await timedRequest(url, downloadInit(options));
    return await acceptDownload(response, url, options.env ?? {});
  } catch (err) {
    return { error: downloadError(err) };
  }
}

function windowsArgs(options: UpdateApplyOptions): string[] {
  const installed = options.installed ?? readInstalledRelease({ env: options.env ?? {} });
  const args = options.silent === true ? ['/SILENT', '/NORESTART', '/CURRENTUSER'] : [];
  if (installed.installRoot !== null) args.push(`/DIR=${installed.installRoot}`);
  return args;
}

function saveInstaller(bytes: Buffer): string {
  const installerPath = join(mkdtempSync(join(tmpdir(), 'sov-update-')), INSTALLER_NAME);
  writeFileSync(installerPath, bytes);
  return installerPath;
}

function shouldLaunch(options: UpdateApplyOptions, env: NodeJS.ProcessEnv): boolean {
  const dryRun = options.dryRun === true || env['SO_UPDATE_DRY_RUN'] === '1';
  return options.platform === 'win32' && !dryRun;
}

function shaProvided(expected: string | null): boolean {
  return expected !== null && expected !== '';
}

function shaMismatch(expected: string | null, digest: string): boolean {
  return shaProvided(expected) && digest !== expected;
}

function successInstructions(installerPath: string, launched: boolean, platform: string): string {
  if (launched) {
    return 'The installer was launched in upgrade mode. Your data folder, setup.json, and license activation stay in place.';
  }
  if (platform === 'win32') {
    return `Verified installer saved at ${installerPath}. Run it to upgrade; data/, setup.json, and license-activation.json are preserved.`;
  }
  return `Verified installer saved at ${installerPath}. Run the Windows installer on the target PC; this download did not modify local books.`;
}

function successResult(input: {
  readonly installerPath: string;
  readonly digest: string;
  readonly verified: boolean;
  readonly launched: boolean;
  readonly platform: string;
}): UpdateApplyResult {
  return {
    ok: true,
    verified: input.verified,
    launched: input.launched,
    installerPath: input.installerPath,
    sha256: input.digest,
    instructions: successInstructions(input.installerPath, input.launched, input.platform),
    telemetrySent: false,
  };
}

function maybeLaunch(options: UpdateApplyOptions, installerPath: string): boolean {
  const env = options.env ?? {};
  if (!shouldLaunch(options, env)) return false;
  (options.spawnInstaller ?? launchInstaller)(installerPath, windowsArgs(options));
  return true;
}

function finishApply(bytes: Buffer, expectedSha: string | null, options: UpdateApplyOptions): UpdateApplyResult {
  const digest = sha256Hex(bytes);
  if (shaMismatch(expectedSha, digest)) {
    return fail('SHA-256 mismatch: refusing to run the downloaded installer', { sha256: digest });
  }
  const installerPath = saveInstaller(bytes);
  const launched = maybeLaunch(options, installerPath);
  return successResult({
    installerPath,
    digest,
    verified: shaProvided(expectedSha),
    launched,
    platform: options.platform ?? 'linux',
  });
}

/**
 * Downloads the installer, verifies SHA-256 when provided, and launches it on Windows
 * unless dry-run/test mode is set. Non-Windows always returns the verified path.
 */
export async function applyAppUpdate(options: UpdateApplyOptions = {}): Promise<UpdateApplyResult> {
  const env = options.env ?? {};
  const opts = { ...options, env };
  const target = await resolveTarget(opts);
  if ('error' in target) return fail(target.error);
  if (!allowedDownloadUrl(target.downloadUrl, env)) return fail('refusing installer download from an unexpected host');
  const downloaded = await downloadInstaller(target.downloadUrl, opts);
  if ('error' in downloaded) return fail(downloaded.error);
  return finishApply(downloaded.bytes, target.sha256, opts);
}
