/**
 * CLI handlers for `check-update [--apply] [--dry-run] [--json]` and `update [--dry-run] [--json]`.
 *
 * @packageDocumentation
 */

import {
  CHECK_UPDATE_FAILED,
  CHECK_UPDATE_OK,
  CHECK_UPDATE_USAGE,
  checkForUpdate,
  formatCheckUpdate,
  type CheckUpdateIo,
  type CheckUpdateOptions,
  type CheckUpdateResult,
  type PackageInfo,
} from './check-update.ts';
import {
  applyUpdate,
  detectInstallMode,
  detectLocalPackageManager,
  isGlobalInstall,
  type CommandRunner,
  type UpdateOutcome,
} from './self-update.ts';

/** Options for {@link runUpdateCli}. */
export interface RunUpdateCliOptions extends CheckUpdateOptions {
  readonly pkg: PackageInfo;
  readonly command?: string;
  readonly scriptPath?: string;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly commandRunner?: CommandRunner;
}

type ParsedUpdateReq =
  | { readonly kind: 'help' }
  | { readonly kind: 'error'; readonly message: string }
  | { readonly kind: 'run'; readonly json: boolean; readonly apply: boolean; readonly dryRun: boolean };

const ALLOWED_FLAGS = new Set(['--json', '--apply', '--dry-run', '--quiet']);

function parseFlags(command: 'check-update' | 'update', argv: readonly string[]): ParsedUpdateReq {
  if (argv.includes('--help') || argv.includes('-h')) return { kind: 'help' };
  const unknown = argv.find((a) => !ALLOWED_FLAGS.has(a));
  if (unknown !== undefined) return { kind: 'error', message: `Unknown option for ${command}: ${unknown}` };
  const flags = new Set(argv);
  const dryRun = flags.has('--dry-run');
  if (command === 'check-update' && dryRun && !flags.has('--apply')) {
    return { kind: 'error', message: '--dry-run requires --apply (or use the update command)' };
  }
  return { kind: 'run', json: flags.has('--json'), apply: command === 'update' || flags.has('--apply'), dryRun };
}

function updateUsage(cmd: string, sub: 'check-update' | 'update'): string {
  if (sub === 'update') {
    return (
      `Usage: ${cmd} update [--dry-run] [--json]\n\n` +
      'Checks npm once and upgrades global installs when a newer version is available.\n' +
      'Project-local installs, npx caches, and source checkouts are never modified.\n'
    );
  }
  return (
    `Usage: ${cmd} check-update [--apply] [--dry-run] [--json]\n\n` +
    'Asks npm once whether a newer version is published. Pass --apply to upgrade global installs.\n'
  );
}

function describeOutcome(result: CheckUpdateResult, outcome: UpdateOutcome): string {
  const head = `Update available: ${result.currentVersion} -> ${result.latestVersion ?? ''} (install: ${outcome.installMode})`;
  if (outcome.applied) return `${head}\nUpdated with: ${outcome.upgradeCommand}\n`;
  if (outcome.dryRun) return `${head}\nDry run: would run: ${outcome.upgradeCommand}\n`;
  if (isGlobalInstall(outcome.installMode)) return `${head}\nRun: ${outcome.upgradeCommand}\n`;
  return `${head}\nThis install is not modified automatically. To upgrade, run:\n  ${outcome.upgradeCommand}\n`;
}

function finishApply(
  result: CheckUpdateResult,
  req: Extract<ParsedUpdateReq, { kind: 'run' }>,
  io: CheckUpdateIo,
  options: RunUpdateCliOptions,
): number {
  const scriptPath = options.scriptPath ?? process.argv[1];
  const mode = detectInstallMode({ scriptPath, env: options.env ?? {} });
  const outcome = applyUpdate({
    packageName: options.pkg.name,
    installMode: mode,
    localManager: detectLocalPackageManager(scriptPath),
    dryRun: req.dryRun,
    ...(options.commandRunner !== undefined ? { runner: options.commandRunner } : {}),
  });
  if (req.json) {
    io.out(JSON.stringify({ ...result, update: outcome }, null, 2) + '\n');
    return outcome.error === undefined ? CHECK_UPDATE_OK : 1;
  }
  if (outcome.error !== undefined) {
    io.err(`Update failed: ${outcome.error}\nRun manually: ${outcome.upgradeCommand}\n`);
    return 1;
  }
  io.out(describeOutcome(result, outcome));
  return CHECK_UPDATE_OK;
}

function reportNoChange(result: CheckUpdateResult, json: boolean, io: CheckUpdateIo): number {
  if (json) {
    io.out(JSON.stringify(result, null, 2) + '\n');
  } else {
    const formatted = formatCheckUpdate(result);
    (formatted.isError ? io.err : io.out)(formatted.text);
  }
  return result.status === 'error' ? CHECK_UPDATE_FAILED : CHECK_UPDATE_OK;
}

/**
 * Run `check-update` or `update`. Never opens books; queries npm only on explicit user invocation.
 */
export async function runUpdateCli(
  command: 'check-update' | 'update',
  argv: readonly string[],
  io: CheckUpdateIo,
  options: RunUpdateCliOptions,
): Promise<number> {
  const req = parseFlags(command, argv);
  const cmdName = options.command ?? options.pkg.name;
  if (req.kind === 'help') {
    io.out(updateUsage(cmdName, command));
    return CHECK_UPDATE_OK;
  }
  if (req.kind === 'error') {
    io.err(req.message + '\n\n' + updateUsage(cmdName, command));
    return CHECK_UPDATE_USAGE;
  }
  const result = await checkForUpdate(options.pkg, options);
  const canApply = req.apply && result.status === 'update-available' && result.updateAvailable;
  return canApply ? finishApply(result, req, io, options) : reportNoChange(result, req.json, io);
}
