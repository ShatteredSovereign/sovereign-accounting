#!/usr/bin/env node
/**
 * Sovereign Suite Windows launcher.
 * Starts the bundled accounting UI with `sa ui --port <n>` and never passes --host,
 * because the accounting CLI rejects unknown flags.
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateSetupJson } from './setup-schema.mjs';
import { buildDesktopWindowLaunch } from './desktop-window.mjs';

export { buildDesktopWindowLaunch, desktopBrowserCandidates, desktopWindowUserDataDir } from './desktop-window.mjs';

export const DEFAULT_UI_PORT = 4173;
export const LOOPBACK_HOST = '127.0.0.1';

/** @typedef {{ name: string, binRel: string, uiArgs: (port: number, dataDir: string) => string[], defaultPort: number }} ModuleLaunchSpec */

/** @type {readonly ModuleLaunchSpec[]} */
export const MODULE_LAUNCH_SPECS = Object.freeze([
  {
    name: 'sovereign-accounting',
    binRel: join('dist', 'cli', 'bin.js'),
    defaultPort: 4173,
    uiArgs: (port, dataDir) => ['ui', '--port', String(port), '--dir', dataDir],
  },
  {
    name: 'sovereign-fixed-assets',
    binRel: join('dist', 'cli', 'bin.js'),
    defaultPort: 3103,
    uiArgs: (port, dataDir) => ['ui', '--port', String(port), '--dir', dataDir],
  },
  {
    name: 'sovereign-payroll',
    binRel: join('dist', 'cli', 'bin.js'),
    defaultPort: 3102,
    uiArgs: (port, dataDir) => ['ui', '--port', String(port), '--dir', dataDir],
  },
  {
    name: 'sovereign-sales-tax',
    binRel: join('dist', 'cli', 'bin.js'),
    defaultPort: 3108,
    uiArgs: (port) => ['ui', '--port', String(port)],
  },
  {
    name: 'sovereign-tax-prep',
    binRel: join('dist', 'cli', 'bin.js'),
    defaultPort: 3101,
    uiArgs: (port, dataDir) => ['ui', '--port', String(port), '--data-dir', dataDir, '--no-open'],
  },
  {
    name: 'sovereign-workpapers',
    binRel: join('dist', 'cli', 'bin.js'),
    defaultPort: 3107,
    uiArgs: (port, dataDir) => ['ui', '--port', String(port), '--dir', dataDir, '--no-open'],
  },
  {
    name: 'sovereign-time-billing',
    binRel: join('dist', 'cli', 'bin.js'),
    defaultPort: 3104,
    uiArgs: (port) => ['ui', '--port', String(port), '--no-open'],
  },
  {
    name: 'sovereign-file-intake',
    binRel: join('dist', 'bin.js'),
    defaultPort: 3109,
    uiArgs: (port) => ['ui', '--port', String(port), '--no-open'],
  },
  {
    name: 'sovereign-eforms',
    binRel: join('dist', 'cli', 'bin.js'),
    defaultPort: 3105,
    uiArgs: (port, dataDir) => ['ui', '--port', String(port), '--data-dir', dataDir, '--no-open'],
  },
  {
    name: 'sovereign-tax-research',
    binRel: join('dist', 'cli', 'bin.js'),
    defaultPort: 3106,
    uiArgs: (port, dataDir) => ['ui', '--port', String(port), '--data-dir', dataDir, '--no-open'],
  },
  {
    name: 'sovereign-model-router',
    binRel: join('dist', 'bin.js'),
    defaultPort: 3110,
    uiArgs: (port) => ['ui', '--port', String(port), '--no-open'],
  },
]);

const MODULE_MAP = new Map(MODULE_LAUNCH_SPECS.map((spec) => [spec.name, spec]));

export function resolveInstallRoot(fromUrl = import.meta.url) {
  return dirname(fileURLToPath(fromUrl));
}

export function bundledNodePath(installRoot) {
  const win = join(installRoot, 'runtime', 'node.exe');
  if (existsSync(win)) return win;
  const unix = join(installRoot, 'runtime', 'bin', 'node');
  if (existsSync(unix)) return unix;
  return process.execPath;
}

export function moduleRoot(installRoot, moduleName) {
  return join(installRoot, 'app', 'modules', moduleName);
}

export function moduleBinPath(installRoot, moduleName) {
  const spec = MODULE_MAP.get(moduleName);
  if (spec === undefined) {
    throw new Error(`Unknown module: ${moduleName}`);
  }
  return join(moduleRoot(installRoot, moduleName), spec.binRel);
}

export function defaultDataDir(installRoot, moduleName) {
  return join(installRoot, 'data', moduleName);
}

/**
 * Build the accounting UI command. Never includes --host.
 * @param {{ installRoot: string, port?: number, dataDir?: string }} opts
 */
export function buildAccountingUiCommand(opts) {
  const port = opts.port ?? DEFAULT_UI_PORT;
  const dataDir = opts.dataDir ?? defaultDataDir(opts.installRoot, 'sovereign-accounting');
  const command = bundledNodePath(opts.installRoot);
  const args = [moduleBinPath(opts.installRoot, 'sovereign-accounting'), 'ui', '--port', String(port), '--dir', dataDir];
  assertNoHostFlag(args);
  return { command, args, port, url: `http://${LOOPBACK_HOST}:${String(port)}/` };
}

/**
 * Build a command that launches any bundled module CLI or UI.
 * Extra args are passed through. --host is stripped so accounting never sees it.
 * @param {{ installRoot: string, moduleName: string, extraArgs?: readonly string[], port?: number }} opts
 */
export function buildModuleCommand(opts) {
  const spec = MODULE_MAP.get(opts.moduleName);
  if (spec === undefined) {
    throw new Error(`Unknown module: ${opts.moduleName}`);
  }
  const extra = [...(opts.extraArgs ?? [])].filter((arg) => arg !== '--host' && arg !== '-host');
  const command = bundledNodePath(opts.installRoot);
  const bin = moduleBinPath(opts.installRoot, opts.moduleName);
  let args;
  if (extra.length === 0) {
    const port = opts.port ?? spec.defaultPort;
    args = [bin, ...spec.uiArgs(port, defaultDataDir(opts.installRoot, opts.moduleName))];
  } else {
    args = [bin, ...extra];
  }
  if (opts.moduleName === 'sovereign-accounting') {
    assertNoHostFlag(args);
  }
  return { command, args };
}

export function commandContainsHostFlag(args) {
  return args.some((arg) => arg === '--host' || arg === '-host' || arg.startsWith('--host='));
}

function assertNoHostFlag(args) {
  if (commandContainsHostFlag(args)) {
    throw new Error('Launcher refused to pass --host; the accounting CLI rejects that flag');
  }
}

export function parseLauncherArgs(argv) {
  const out = {
    headless: false,
    printCommand: false,
    port: DEFAULT_UI_PORT,
    moduleName: 'sovereign-accounting',
    extraArgs: /** @type {string[]} */ ([]),
    help: false,
  };
  const args = [...argv];
  if (args[0] === 'module') {
    args.shift();
    const name = args.shift();
    if (name === undefined || name === '--help') {
      out.help = true;
      return out;
    }
    out.moduleName = name;
    if (args[0] === '--') args.shift();
    out.extraArgs = args;
    return out;
  }
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === '--headless' || arg === '--no-browser') out.headless = true;
    else if (arg === '--print-command') out.printCommand = true;
    else if (arg === '--help' || arg === '-h') out.help = true;
    else if (arg === '--port' && args[i + 1] !== undefined) {
      out.port = parsePort(args[i + 1]);
      i += 1;
    } else if (arg.startsWith('--port=')) {
      out.port = parsePort(arg.slice('--port='.length));
    }
  }
  return out;
}

function parsePort(raw) {
  if (!/^\d{1,5}$/.test(raw)) throw new Error(`Invalid --port: ${raw}`);
  const port = Number.parseInt(raw, 10);
  if (port < 1 || port > 65535) throw new Error(`Invalid --port: ${raw}`);
  return port;
}

export function readInstalledSetup(installRoot) {
  const localApp = process.env['LOCALAPPDATA'];
  const candidates = [
    localApp ? join(localApp, 'SovereignSuite', 'setup.json') : '',
    join(installRoot, 'setup.json'),
  ].filter(Boolean);
  for (const path of candidates) {
    if (!existsSync(path)) continue;
    const parsed = JSON.parse(readFileSync(path, 'utf8'));
    const checked = validateSetupJson(parsed);
    if (checked.ok) return checked.setup;
  }
  return null;
}

export async function waitForHttpOk(url, timeoutMs = 30000) {
  const start = Date.now();
  let lastError = 'not started';
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(url, { redirect: 'manual' });
      if (res.status === 200) return true;
      lastError = `HTTP ${String(res.status)}`;
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err);
    }
    await new Promise((resolveWait) => setTimeout(resolveWait, 200));
  }
  throw new Error(`Timed out waiting for ${url}: ${lastError}`);
}

export function openDefaultBrowser(url) {
  if (process.platform === 'win32') {
    const launch = buildDesktopWindowLaunch(url);
    if (launch.userDataDir) mkdirSync(launch.userDataDir, { recursive: true });
    spawn(launch.command, launch.args, { detached: true, stdio: 'ignore', windowsHide: true }).unref();
    return;
  }
  const opener = process.platform === 'darwin' ? 'open' : 'xdg-open';
  spawn(opener, [url], { detached: true, stdio: 'ignore' }).unref();
}

function ensureDir(path) {
  mkdirSync(path, { recursive: true });
}

function spawnLogged(command, args, cwd) {
  return spawn(command, args, {
    cwd,
    stdio: 'inherit',
    windowsHide: true,
    env: process.env,
  });
}

async function waitForChild(child) {
  return await new Promise((resolveExit, reject) => {
    child.on('error', reject);
    child.on('exit', (code, signal) => {
      if (signal) resolveExit(1);
      else resolveExit(code ?? 0);
    });
  });
}

function printHelp() {
  process.stdout.write(
    [
      'Sovereign Suite launcher',
      '  suite-launcher.mjs [--port 4173] [--headless|--no-browser] [--print-command]',
      '  suite-launcher.mjs module <name> [--] [module CLI args...]',
      '',
    ].join('\n'),
  );
}

async function launchAccountingUi(parsed, installRoot) {
  const dataDir = defaultDataDir(installRoot, 'sovereign-accounting');
  ensureDir(dataDir);
  const built = buildAccountingUiCommand({ installRoot, port: parsed.port, dataDir });
  if (parsed.printCommand) {
    process.stdout.write(`${JSON.stringify(built)}\n`);
    return 0;
  }
  const child = spawnLogged(built.command, built.args, dataDir);
  try {
    await waitForHttpOk(built.url);
  } catch (err) {
    child.kill();
    throw err;
  }
  process.stdout.write(`Sovereign Suite is ready at ${built.url}\n`);
  if (!parsed.headless) openDefaultBrowser(built.url);
  const stop = () => {
    child.kill();
  };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  return await waitForChild(child);
}

async function launchModule(parsed, installRoot) {
  if (!MODULE_MAP.has(parsed.moduleName)) {
    throw new Error(`Unknown module: ${parsed.moduleName}`);
  }
  ensureDir(defaultDataDir(installRoot, parsed.moduleName));
  const built = buildModuleCommand({
    installRoot,
    moduleName: parsed.moduleName,
    extraArgs: parsed.extraArgs,
    port: parsed.port,
  });
  if (parsed.printCommand) {
    process.stdout.write(`${JSON.stringify(built)}\n`);
    return 0;
  }
  const child = spawnLogged(built.command, built.args, defaultDataDir(installRoot, parsed.moduleName));
  return await waitForChild(child);
}

export async function main(argv = process.argv.slice(2), installRoot = resolveInstallRoot()) {
  const parsed = parseLauncherArgs(argv);
  if (parsed.help) {
    printHelp();
    return 0;
  }
  readInstalledSetup(installRoot);
  if (parsed.moduleName !== 'sovereign-accounting' || parsed.extraArgs.length > 0) {
    return await launchModule(parsed, installRoot);
  }
  return await launchAccountingUi(parsed, installRoot);
}

function isDirectRun() {
  const entry = process.argv[1];
  if (entry === undefined) return false;
  return resolve(entry) === fileURLToPath(import.meta.url);
}

if (isDirectRun()) {
  main().then(
    (code) => {
      process.exitCode = code;
    },
    (err) => {
      process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
      process.exitCode = 1;
    },
  );
}
