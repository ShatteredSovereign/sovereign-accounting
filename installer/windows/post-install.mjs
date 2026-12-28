#!/usr/bin/env node
/**
 * Post-install / upgrade preservation for the Windows Sovereign Suite.
 * Never overwrites setup.json, license-activation.json, or anything under data/.
 * Writes installer-version.json so the running app knows its installer tag.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildSetupJson } from './setup-schema.mjs';

export const INSTALLER_VERSION_FILE = 'installer-version.json';
export const SETUP_FILE = 'setup.json';
export const LICENSE_FILE = 'license-activation.json';
export const DATA_DIR = 'data';

/**
 * @param {string} root
 * @returns {string[]}
 */
export function protectedPaths(root) {
  return [join(root, SETUP_FILE), join(root, LICENSE_FILE), join(root, DATA_DIR)];
}

/**
 * @param {string} path
 * @returns {string | null}
 */
function readIfPresent(path) {
  return existsSync(path) ? readFileSync(path, 'utf8') : null;
}

/**
 * Snapshot of user-owned files so tests can prove an upgrade left them untouched.
 * @param {string} installRoot
 * @param {string} [localAppRoot]
 */
export function snapshotUserData(installRoot, localAppRoot) {
  const roots = [installRoot];
  if (localAppRoot && resolve(localAppRoot) !== resolve(installRoot)) roots.push(localAppRoot);
  /** @type {Record<string, string | null>} */
  const files = {};
  for (const root of roots) {
    files[join(root, SETUP_FILE)] = readIfPresent(join(root, SETUP_FILE));
    files[join(root, LICENSE_FILE)] = readIfPresent(join(root, LICENSE_FILE));
    const dataRoot = join(root, DATA_DIR);
    files[join(dataRoot, LICENSE_FILE)] = readIfPresent(join(dataRoot, LICENSE_FILE));
    files[join(dataRoot, 'sovereign-accounting', LICENSE_FILE)] = readIfPresent(
      join(dataRoot, 'sovereign-accounting', LICENSE_FILE),
    );
    files[join(dataRoot, 'sovereign-accounting', 'books.sqlite')] = readIfPresent(
      join(dataRoot, 'sovereign-accounting', 'books.sqlite'),
    );
  }
  return files;
}

/**
 * @param {string} path
 * @param {string} contents
 */
function writeNewFile(path, contents) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, contents, 'utf8');
}

/**
 * Fresh install writes setup.json only when it is missing. Upgrades leave it verbatim.
 * @param {{ installRoot: string, localAppRoot?: string, mode?: string, sharedFolder?: string | null, installedAt?: string }} input
 * @returns {{ wroteSetup: boolean, setupPath: string | null }}
 */
export function preserveOrWriteSetup(input) {
  const candidates = [join(input.installRoot, SETUP_FILE)];
  if (input.localAppRoot) candidates.push(join(input.localAppRoot, SETUP_FILE));
  for (const path of candidates) {
    if (existsSync(path)) return { wroteSetup: false, setupPath: path };
  }
  const setup = buildSetupJson({
    mode: input.mode === 'join-firm' ? 'join-firm' : 'main-firm',
    sharedFolder: input.sharedFolder ?? null,
    installedAt: input.installedAt ?? new Date().toISOString(),
  });
  const destRoot = input.localAppRoot && input.localAppRoot.trim() !== '' ? input.localAppRoot : input.installRoot;
  const dest = join(destRoot, SETUP_FILE);
  writeNewFile(dest, `${JSON.stringify(setup, null, 2)}\n`);
  if (resolve(destRoot) !== resolve(input.installRoot) && !existsSync(join(input.installRoot, SETUP_FILE))) {
    writeNewFile(join(input.installRoot, SETUP_FILE), `${JSON.stringify(setup, null, 2)}\n`);
  }
  return { wroteSetup: true, setupPath: dest };
}

/**
 * @param {{ tag: string, version: string, installedAt?: string }} input
 */
export function buildInstallerVersionJson(input) {
  return {
    tag: input.tag,
    version: input.version,
    installedAt: input.installedAt ?? new Date().toISOString(),
  };
}

/**
 * Apply post-install writes. User data paths are never created, deleted, or rewritten
 * except for writing a default setup.json on a true fresh install.
 * @param {{
 *   installRoot: string,
 *   localAppRoot?: string,
 *   tag: string,
 *   version: string,
 *   mode?: string,
 *   sharedFolder?: string | null,
 *   installedAt?: string,
 * }} input
 */
export function runPostInstall(input) {
  const installRoot = resolve(input.installRoot);
  mkdirSync(installRoot, { recursive: true });
  const setup = preserveOrWriteSetup({ ...input, installRoot });
  const versionDoc = buildInstallerVersionJson(input);
  writeNewFile(join(installRoot, INSTALLER_VERSION_FILE), `${JSON.stringify(versionDoc, null, 2)}\n`);
  return { setup, version: versionDoc };
}

function parseArgs(argv) {
  /** @type {Record<string, string>} */
  const out = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg?.startsWith('--') && argv[i + 1] !== undefined) {
      out[arg.slice(2)] = argv[i + 1];
      i += 1;
    }
  }
  return out;
}

function isDirectRun() {
  const entry = process.argv[1];
  if (entry === undefined) return false;
  return resolve(entry) === fileURLToPath(import.meta.url);
}

if (isDirectRun()) {
  const args = parseArgs(process.argv.slice(2));
  const installRoot = args['install-root'] ?? '';
  if (installRoot === '') {
    process.stderr.write('post-install requires --install-root\n');
    process.exitCode = 1;
  } else {
    runPostInstall({
      installRoot,
      localAppRoot: args['local-app'],
      tag: args['tag'] ?? 'installer-v0.2.0',
      version: args['version'] ?? '0.2.0',
      mode: args['mode'],
      sharedFolder: args['shared-folder'] === '' ? null : (args['shared-folder'] ?? null),
    });
  }
}
