/**
 * Install-mode and local package-manager detection for sovereign-accounting.
 *
 * @packageDocumentation
 */

import * as fs from 'node:fs';
import * as path from 'node:path';

/** Where the running CLI binary is installed. */
export type InstallMode =
  | 'global-npm'
  | 'global-pnpm'
  | 'global-yarn'
  | 'global-bun'
  | 'npx'
  | 'local'
  | 'unknown';

/** Package manager used to phrase or run the upgrade. */
export type PackageManager = 'npm' | 'pnpm' | 'yarn' | 'bun';

/** Inputs used to detect the install mode of the running binary. */
export interface InstallDetectInput {
  readonly scriptPath: string | undefined;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly exists?: (p: string) => boolean;
  readonly realpath?: (p: string) => string;
}

const GLOBAL_MARKERS: ReadonlyArray<readonly [RegExp, InstallMode]> = [
  [/(?:^|\/)\.pnpm-global\/|(?:^|\/)pnpm\/global\//, 'global-pnpm'],
  [/(?:^|\/)yarn\/(?:data\/)?global\//, 'global-yarn'],
  [/(?:^|\/)\.bun\/install\/global\//, 'global-bun'],
];

function safeRealpath(p: string, realpath: (p: string) => string): string {
  try {
    return realpath(p);
  } catch {
    return p;
  }
}

function normalizePath(p: string): string {
  return p.replace(/\\/g, '/').toLowerCase();
}

function pathsForPath(p: string): path.PlatformPath {
  return p.includes('\\') || /^[a-zA-Z]:/.test(p) ? path.win32 : path.posix;
}

function stripTrailingSlashes(value: string): string {
  let end = value.length;
  while (end > 0 && value[end - 1] === '/') end -= 1;
  return value.slice(0, end);
}

function modeFromGlobalPrefix(normalized: string, env: InstallDetectInput['env']): InstallMode | null {
  const prefixes: ReadonlyArray<readonly [string | undefined, InstallMode]> = [
    [env['npm_config_prefix'], 'global-npm'],
    [env['PNPM_HOME'], 'global-pnpm'],
    [env['BUN_INSTALL'], 'global-bun'],
  ];
  for (const [prefix, mode] of prefixes) {
    if (prefix === undefined || prefix === '') continue;
    const base = stripTrailingSlashes(normalizePath(prefix));
    const underPrefix = normalized.startsWith(base + '/') ? normalized.slice(base.length + 1) : '';
    if (/^(?:lib\/)?node_modules\//.test(underPrefix)) return mode;
  }
  return null;
}

/** Classify a normalized binary path by well-known install directory markers. */
export function classifyInstallPath(normalized: string): InstallMode | null {
  if (/(?:^|\/)_npx\//.test(normalized)) return 'npx';
  for (const [marker, mode] of GLOBAL_MARKERS) {
    if (marker.test(normalized)) return mode;
  }
  return null;
}

const MAX_ANCESTOR_DEPTH = 64;

function nearestProjectRoot(startDir: string, exists: (p: string) => boolean, paths: path.PlatformPath): string | null {
  let dir = startDir;
  for (let depth = 0; depth < MAX_ANCESTOR_DEPTH; depth += 1) {
    if (exists(paths.join(dir, 'package.json'))) return dir;
    const parent = paths.dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
  return null;
}

function modeFromNodeModules(realPath: string, exists: (p: string) => boolean, paths: path.PlatformPath): InstallMode {
  const parts = realPath.split(/[\\/]/);
  const idx = parts.indexOf('node_modules');
  if (idx <= 0) return 'unknown';
  const container = parts.slice(0, idx).join('/') || '/';
  if (paths.basename(container) === 'lib') return 'global-npm';
  return exists(paths.join(container, 'package.json')) ? 'local' : 'global-npm';
}

/**
 * Detect how the running CLI was installed from its resolved script path.
 * Unknown layouts are treated conservatively by callers (never mutated).
 */
export function detectInstallMode(input: InstallDetectInput): InstallMode {
  if (!input.scriptPath) return 'unknown';
  const realpath = input.realpath ?? ((p: string): string => fs.realpathSync(p));
  const exists = input.exists ?? ((p: string): boolean => fs.existsSync(p));
  const paths = pathsForPath(input.scriptPath);
  const real = safeRealpath(input.scriptPath, realpath);
  const normalized = normalizePath(real);
  const direct = classifyInstallPath(normalized) ?? modeFromGlobalPrefix(normalized, input.env);
  if (direct !== null) return direct;
  if (normalized.split('/').includes('node_modules')) return modeFromNodeModules(real, exists, paths);
  return nearestProjectRoot(paths.dirname(real), exists, paths) === null ? 'unknown' : 'local';
}

const LOCKFILE_MANAGERS: ReadonlyArray<readonly [readonly string[], PackageManager]> = [
  [['pnpm-lock.yaml'], 'pnpm'],
  [['yarn.lock'], 'yarn'],
  [['bun.lock', 'bun.lockb'], 'bun'],
];

/** Pick the package manager that manages a project-local install, from lockfiles next to it. */
export function detectLocalPackageManager(
  scriptPath: string | undefined,
  exists: (p: string) => boolean = (p: string): boolean => fs.existsSync(p),
): PackageManager {
  if (scriptPath === undefined) return 'npm';
  const paths = pathsForPath(scriptPath);
  const parts = scriptPath.split(/[\\/]/);
  const idx = parts.indexOf('node_modules');
  const root = idx > 0 ? parts.slice(0, idx).join('/') || '/' : paths.dirname(scriptPath);
  const project = nearestProjectRoot(root, exists, paths) ?? root;
  for (const [lockfiles, manager] of LOCKFILE_MANAGERS) {
    if (lockfiles.some((f) => exists(paths.join(project, f)))) return manager;
  }
  return 'npm';
}
