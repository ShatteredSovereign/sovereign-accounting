/**
 * Explicit, opt-in self-update execution for global installs.
 *
 * Package managers are spawned with `execFileSync` and an argument array
 * (never a shell). Project-local `node_modules`, `npx` caches, and source
 * checkouts are never modified.
 *
 * @packageDocumentation
 */

import { execFileSync } from 'node:child_process';
import type { InstallMode, PackageManager } from './install-mode.ts';

export {
  classifyInstallPath,
  detectInstallMode,
  detectLocalPackageManager,
  type InstallDetectInput,
  type InstallMode,
  type PackageManager,
} from './install-mode.ts';

/** Result of an explicit update run. */
export interface UpdateOutcome {
  readonly installMode: InstallMode;
  readonly packageManager: PackageManager;
  readonly upgradeCommand: string;
  readonly applied: boolean;
  readonly dryRun: boolean;
  readonly error?: string;
}

/** Injectable runner for package-manager processes. */
export type CommandRunner = (
  file: string,
  args: readonly string[],
) => { readonly status: number; readonly stdout: string; readonly stderr: string };

const GLOBAL_MANAGER: Partial<Record<InstallMode, PackageManager>> = {
  'global-npm': 'npm',
  'global-pnpm': 'pnpm',
  'global-yarn': 'yarn',
  'global-bun': 'bun',
};

const GLOBAL_COMMAND: Record<PackageManager, (pkg: string) => string> = {
  npm: (pkg) => `npm install -g ${pkg}@latest`,
  pnpm: (pkg) => `pnpm add -g ${pkg}@latest`,
  yarn: (pkg) => `yarn global add ${pkg}@latest`,
  bun: (pkg) => `bun add -g ${pkg}@latest`,
};

const LOCAL_COMMAND: Record<PackageManager, (pkg: string) => string> = {
  npm: (pkg) => `npm install -D ${pkg}@latest`,
  pnpm: (pkg) => `pnpm add -D ${pkg}@latest`,
  yarn: (pkg) => `yarn add -D ${pkg}@latest`,
  bun: (pkg) => `bun add -d ${pkg}@latest`,
};

/** Return true only for global install modes, the only ones `update` may modify. */
export function isGlobalInstall(mode: InstallMode): boolean {
  return GLOBAL_MANAGER[mode] !== undefined;
}

/** Choose the package manager and exact upgrade command for an install mode. */
export function upgradeCommandFor(
  mode: InstallMode,
  packageName: string,
  localManager: PackageManager,
): { readonly packageManager: PackageManager; readonly command: string } {
  const globalManager = GLOBAL_MANAGER[mode];
  if (globalManager !== undefined) {
    return { packageManager: globalManager, command: GLOBAL_COMMAND[globalManager](packageName) };
  }
  if (mode === 'npx') return { packageManager: 'npm', command: `npx ${packageName}@latest` };
  return { packageManager: localManager, command: LOCAL_COMMAND[localManager](packageName) };
}

/* node:coverage disable */
function textFromUnknown(v: unknown): string {
  return typeof v === 'string' ? v : '';
}

const defaultRunner: CommandRunner = (file, args) => {
  try {
    const stdout = execFileSync(file, [...args], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 120_000,
      shell: false,
      windowsHide: true,
    });
    return { status: 0, stdout, stderr: '' };
  } catch (err: unknown) {
    const e = err as { status?: number; stdout?: unknown; stderr?: unknown; message?: string };
    return {
      status: e.status ?? 1,
      stdout: textFromUnknown(e.stdout),
      stderr: textFromUnknown(e.stderr) || (e.message ?? ''),
    };
  }
};
/* node:coverage enable */

/** Resolve how to spawn a package manager without a shell (Windows `.cmd` shims go through cmd.exe explicitly). */
export function spawnTarget(
  manager: PackageManager,
  args: readonly string[],
  platform: NodeJS.Platform = process.platform,
): { readonly file: string; readonly args: readonly string[] } {
  if (platform !== 'win32') return { file: manager, args };
  return { file: 'cmd.exe', args: ['/d', '/s', '/c', `${manager}.cmd`, ...args] };
}

/** Options for {@link applyUpdate}. */
export interface ApplyUpdateOptions {
  readonly packageName: string;
  readonly installMode: InstallMode;
  readonly localManager: PackageManager;
  readonly dryRun: boolean;
  readonly runner?: CommandRunner;
  readonly platform?: NodeJS.Platform;
}

/**
 * Upgrade a global install when explicitly requested and not a dry run.
 * Every other install mode only reports the command to run.
 */
export function applyUpdate(options: ApplyUpdateOptions): UpdateOutcome {
  const { packageManager, command } = upgradeCommandFor(options.installMode, options.packageName, options.localManager);
  const base = { installMode: options.installMode, packageManager, upgradeCommand: command, dryRun: options.dryRun };
  if (options.dryRun || !isGlobalInstall(options.installMode)) return { ...base, applied: false };
  const [, ...pmArgs] = command.split(' ');
  const target = spawnTarget(packageManager, pmArgs, options.platform);
  const res = (options.runner ?? defaultRunner)(target.file, target.args);
  if (res.status === 0) return { ...base, applied: true };
  const detail = res.stderr.trim() || `exit code ${res.status}`;
  return { ...base, applied: false, error: `${command} failed: ${detail}` };
}
