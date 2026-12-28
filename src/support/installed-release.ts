/**
 * Installed app version and installer tag for the running copy.
 * Prefers installer-version.json / SO_INSTALLER_TAG so installer-v0.2.0 and
 * installer-v0.2.1 stay distinguishable when package.json is unchanged.
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { findPackageFacts } from './package-facts.ts';

const MAX_JSON_BYTES = 64 * 1024;
const PLACEHOLDER_VERSION = '0.0.0';

/** Version + installer tag of the running install. */
export interface InstalledRelease {
  readonly version: string;
  readonly tag: string;
  readonly installRoot: string | null;
}

interface InstallerVersionFile {
  readonly tag: string;
  readonly version: string;
}

function readSmallJson(path: string): unknown {
  try {
    const text = readFileSync(path, 'utf8');
    if (Buffer.byteLength(text, 'utf8') > MAX_JSON_BYTES) return null;
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
}

function parseInstallerVersion(value: unknown): InstallerVersionFile | null {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null;
  const rec = value as Record<string, unknown>;
  const tag = rec['tag'];
  const version = rec['version'];
  if (typeof tag !== 'string' || tag.trim() === '') return null;
  if (typeof version !== 'string' || version.trim() === '') return null;
  return { tag: tag.trim(), version: version.trim() };
}

function usableVersion(value: string | undefined): string | null {
  if (value === undefined) return null;
  const trimmed = value.trim();
  if (trimmed === '' || trimmed === PLACEHOLDER_VERSION || trimmed === 'unknown') return null;
  return trimmed;
}

function tagFromVersion(version: string): string {
  return version.startsWith('installer-v') ? version : `installer-v${version}`;
}

function versionFromTag(tag: string): string | null {
  const match = /^installer-v(.+)$/.exec(tag.trim());
  return match?.[1] !== undefined && match[1] !== '' ? match[1] : null;
}

function candidateRoots(startDir: string, env: NodeJS.ProcessEnv): string[] {
  const roots: string[] = [];
  const explicit = env['SO_INSTALL_ROOT']?.trim() ?? '';
  if (explicit !== '') roots.push(explicit);
  const localApp = env['LOCALAPPDATA']?.trim() ?? '';
  if (localApp !== '') roots.push(join(localApp, 'SovereignSuite'));
  let dir = startDir;
  for (let i = 0; i < 8; i += 1) {
    roots.push(dir);
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return roots;
}

function findInstallRoot(startDir: string, env: NodeJS.ProcessEnv): { root: string; meta: InstallerVersionFile | null } | null {
  for (const root of candidateRoots(startDir, env)) {
    const metaPath = join(root, 'installer-version.json');
    if (existsSync(metaPath)) {
      return { root, meta: parseInstallerVersion(readSmallJson(metaPath)) };
    }
    if (existsSync(join(root, 'setup.json')) || existsSync(join(root, 'suite-launcher.mjs'))) {
      return { root, meta: null };
    }
  }
  return null;
}

function packageVersion(startDir: string): string | null {
  const facts = findPackageFacts(startDir);
  return usableVersion(facts.version);
}

/**
 * Reads the installed version and installer tag. Never returns the placeholder `0.0.0`
 * when a real package.json or installer-version.json is available.
 */
export function readInstalledRelease(
  opts: {
    readonly startDir?: string;
    readonly env?: NodeJS.ProcessEnv;
  } = {},
): InstalledRelease {
  const env = opts.env ?? {};
  const startDir = opts.startDir ?? dirname(fileURLToPath(import.meta.url));
  const found = findInstallRoot(startDir, env);
  const tag = firstNonEmpty(env['SO_INSTALLER_TAG'], found?.meta?.tag);
  const version = firstUsableVersion([
    found?.meta?.version,
    versionFromTag(tag) ?? undefined,
    packageVersion(startDir) ?? undefined,
    env['npm_package_version'],
  ]);
  return {
    version,
    tag: tag !== '' ? tag : tagFromVersion(version),
    installRoot: found?.root ?? null,
  };
}

function firstNonEmpty(...values: Array<string | undefined>): string {
  for (const value of values) {
    const trimmed = value?.trim() ?? '';
    if (trimmed !== '') return trimmed;
  }
  return '';
}

function firstUsableVersion(values: Array<string | undefined | null>): string {
  for (const value of values) {
    const usable = usableVersion(value ?? undefined);
    if (usable !== null) return usable;
  }
  return 'unknown';
}
