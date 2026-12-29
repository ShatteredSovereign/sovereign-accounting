import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  SETUP_MODES,
  SETUP_SCHEMA_VERSION,
  buildSetupJson,
  validateSetupJson,
} from '../installer/windows/setup-schema.mjs';
import { runPostInstall, snapshotUserData } from '../installer/windows/post-install.mjs';
import {
  DEFAULT_UI_PORT,
  MODULE_LAUNCH_SPECS,
  buildAccountingUiCommand,
  buildDesktopWindowLaunch,
  buildModuleCommand,
  commandContainsHostFlag,
  desktopBrowserCandidates,
  desktopWindowUserDataDir,
  parseLauncherArgs,
} from '../installer/windows/suite-launcher.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const LOCK_PATH = join(ROOT, 'installer/windows/modules.lock.json');
const START_HERE = join(ROOT, 'installer/windows/START-HERE.txt');

function readText(path: string): string {
  return readFileSync(path, 'utf8').replace(/\r\n/g, '\n');
}

const EXPECTED_PINS: Readonly<Record<string, string>> = {
  'sovereign-accounting': '4bc5f77',
  'sovereign-fixed-assets': '0d07536',
  'sovereign-payroll': '80d5b1e',
  'sovereign-sales-tax': 'b80bd64',
  'sovereign-tax-prep': 'b600750',
  'sovereign-workpapers': 'f7f5f52',
  'sovereign-time-billing': 'e1a2d8e',
  'sovereign-file-intake': '027d06b',
  'sovereign-eforms': '564464d',
  'sovereign-tax-research': 'b915d8f',
  'sovereign-model-router': '0f97c21',
};

describe('Windows Sovereign Suite installer sources', () => {
  it('pins all 11 suite modules in modules.lock.json to the Clean Alpha commits', () => {
    const lock = JSON.parse(readText(LOCK_PATH)) as {
      schemaVersion: string;
      suiteVersion: string;
      node: { version: string; windowsX64Zip: string; sha256: string };
      modules: Array<{ name: string; repo: string; commit: string; fullCommit: string; useCheckedOutHead: boolean }>;
    };
    assert.equal(lock.schemaVersion, 'sovereign.modules-lock.v1');
    assert.equal(lock.suiteVersion, '0.2.0');
    assert.equal(lock.modules.length, 11);
    assert.equal(lock.node.version, '24.24.0');
    assert.equal(lock.node.windowsX64Zip, 'https://nodejs.org/dist/v24.24.0/node-v24.24.0-win-x64.zip');
    assert.equal(lock.node.sha256, '97cde0e6f2bfc44422cdb37ea507ca06f257b8bd70852ee532d44684e46561fc');

    const names = lock.modules.map((m) => m.name);
    assert.deepEqual(names, Object.keys(EXPECTED_PINS));
    for (const mod of lock.modules) {
      const pin = EXPECTED_PINS[mod.name];
      assert.equal(typeof pin, 'string');
      assert.equal(mod.commit, pin);
      assert.equal(mod.fullCommit.startsWith(pin!), true);
      assert.equal(mod.repo, `ShatteredSovereign/${mod.name}`);
    }
    const accounting = lock.modules.find((m) => m.name === 'sovereign-accounting');
    assert.equal(accounting?.useCheckedOutHead, true);
    assert.equal(lock.modules.filter((m) => m.useCheckedOutHead).length, 1);
  });

  it('builds sa ui --port 4173 with no --host flag', () => {
    const built = buildAccountingUiCommand({ installRoot: ROOT, port: DEFAULT_UI_PORT });
    assert.equal(built.port, 4173);
    assert.equal(built.url, 'http://127.0.0.1:4173/');
    assert.equal(built.args.includes('ui'), true);
    assert.equal(built.args.includes('--port'), true);
    assert.equal(built.args.includes('4173'), true);
    assert.equal(commandContainsHostFlag(built.args), false);
    assert.equal(built.args.includes('--host'), false);
    assert.equal(built.args.some((arg) => arg.includes('--host')), false);

    const parsed = parseLauncherArgs(['--print-command', '--port', '4173', '--headless']);
    assert.equal(parsed.port, 4173);
    assert.equal(parsed.headless, true);
    assert.equal(parsed.printCommand, true);

    const payroll = buildModuleCommand({
      installRoot: ROOT,
      moduleName: 'sovereign-payroll',
      extraArgs: ['ui', '--port', '3102', '--host', '127.0.0.1'],
    });
    assert.equal(payroll.args.includes('--host'), false);
    assert.equal(MODULE_LAUNCH_SPECS.length, 11);
  });

  it('accepts a valid setup.json and rejects a bad mode or schema', () => {
    const good = buildSetupJson({
      mode: 'main-firm',
      sharedFolder: null,
      installedAt: '2026-12-28T00:00:00.000Z',
    });
    assert.equal(good.schemaVersion, SETUP_SCHEMA_VERSION);
    assert.equal(validateSetupJson(good).ok, true);

    const join = buildSetupJson({
      mode: 'join-firm',
      sharedFolder: 'D:\\FirmShare',
      installedAt: '2026-12-28T00:00:00.000Z',
    });
    assert.equal(join.mode, 'join-firm');
    assert.equal(join.sharedFolder, 'D:\\FirmShare');
    assert.deepEqual([...SETUP_MODES], ['main-firm', 'join-firm']);

    assert.equal(validateSetupJson(null).ok, false);
    assert.equal(validateSetupJson({ schemaVersion: SETUP_SCHEMA_VERSION, mode: 'solo', sharedFolder: null, installedAt: 'x' }).ok, false);
    assert.equal(validateSetupJson({ schemaVersion: 'nope', mode: 'main-firm', sharedFolder: null, installedAt: 'x' }).ok, false);
    assert.equal(validateSetupJson({ schemaVersion: SETUP_SCHEMA_VERSION, mode: 'main-firm', sharedFolder: 12, installedAt: 'x' }).ok, false);
  });

  it('keeps START-HERE.txt plain and includes the SmartScreen note', () => {
    const text = readText(START_HERE);
    assert.equal(text.includes('Windows may say it protected your PC. Click More info, then Run anyway.'), true);
    assert.equal(text.toLowerCase().includes('local ai'), false);
    assert.equal(text.includes('Double-click'), true);
    assert.equal(text.includes('dedicated Sovereign Suite window'), true);
  });

  it('builds a dedicated Edge or Chrome app window and falls back to cmd start', () => {
    const env = {
      ProgramFiles: '/Program Files',
      'ProgramFiles(x86)': '/Program Files (x86)',
      LOCALAPPDATA: '/LocalAppData',
    };
    const edgePf = join('/Program Files', 'Microsoft', 'Edge', 'Application', 'msedge.exe');
    const chromePf = join('/Program Files', 'Google', 'Chrome', 'Application', 'chrome.exe');
    const chromeX86 = join('/Program Files (x86)', 'Google', 'Chrome', 'Application', 'chrome.exe');
    const chromeLocal = join('/LocalAppData', 'Google', 'Chrome', 'Application', 'chrome.exe');
    const candidates = desktopBrowserCandidates(env);
    assert.equal(candidates[0], edgePf);
    assert.equal(candidates.includes(chromePf), true);
    assert.equal(candidates.includes(chromeLocal), true);
    assert.equal(desktopWindowUserDataDir(env), join('/LocalAppData', 'SovereignSuite', 'app-window'));
    assert.equal(desktopWindowUserDataDir({}), join('SovereignSuite', 'app-window'));
    assert.equal(desktopBrowserCandidates({}).some((p) => p.includes('msedge.exe')), true);
    assert.equal(desktopBrowserCandidates().length > 0, true);

    const edgeLaunch = buildDesktopWindowLaunch('http://127.0.0.1:4173/', {
      env,
      existsSync: (path) => path === edgePf || path === chromePf,
    });
    assert.equal(edgeLaunch.mode, 'app-window');
    assert.equal(edgeLaunch.command, edgePf);
    assert.deepEqual(edgeLaunch.args, [
      '--app=http://127.0.0.1:4173/',
      `--user-data-dir=${join('/LocalAppData', 'SovereignSuite', 'app-window')}`,
      '--window-size=1360,860',
      '--new-window',
    ]);

    const chromeLaunch = buildDesktopWindowLaunch('http://127.0.0.1:4173/', {
      env,
      existsSync: (path) => path === chromeX86,
      userDataDir: '/custom-profile',
    });
    assert.equal(chromeLaunch.command, chromeX86);
    assert.equal(chromeLaunch.userDataDir, '/custom-profile');
    assert.equal(chromeLaunch.args.includes('--user-data-dir=/custom-profile'), true);

    const localChrome = buildDesktopWindowLaunch('http://127.0.0.1:4173/', {
      env,
      existsSync: (path) => path === chromeLocal,
    });
    assert.equal(localChrome.command, chromeLocal);
    assert.equal(localChrome.mode, 'app-window');

    const fallback = buildDesktopWindowLaunch('http://127.0.0.1:4173/', {
      env,
      existsSync: () => false,
    });
    assert.equal(fallback.mode, 'browser-tab');
    assert.equal(fallback.command, 'cmd.exe');
    assert.deepEqual(fallback.args, ['/c', 'start', '', 'http://127.0.0.1:4173/']);
    assert.equal(fallback.userDataDir, null);

    const liveFallback = buildDesktopWindowLaunch('http://127.0.0.1:4173/', {
      env: { ProgramFiles: '/no-such-pf', 'ProgramFiles(x86)': '/no-such-x86', LOCALAPPDATA: '/no-such-local' },
    });
    assert.equal(liveFallback.mode, 'browser-tab');
  });

  it('runs the Windows smoke test with silent Inno flags and an install log', () => {
    const smoke = readText(join(ROOT, 'installer/windows/smoke-test.ps1'));
    const stage = readText(join(ROOT, 'installer/windows/build-stage.ps1'));
    assert.equal(stage.includes('desktop-window.mjs'), true);
    assert.equal(smoke.includes('desktop-window.mjs'), true);
    assert.equal(smoke.includes('/SP-'), true);
    assert.equal(smoke.includes('/VERYSILENT'), true);
    assert.equal(smoke.includes('/SUPPRESSMSGBOXES'), true);
    assert.equal(smoke.includes('/NORESTART'), true);
    assert.equal(smoke.includes('/CURRENTUSER'), true);
    assert.equal(smoke.includes('/DIR='), true);
    assert.equal(smoke.includes('inno-install.log'), true);
    assert.equal(smoke.includes('/LOG='), true);
    const iss = readText(join(ROOT, 'installer/windows/sovereign-suite.iss'));
    assert.equal(iss.includes('skipifsilent'), true);
    assert.equal(iss.includes('PrivilegesRequired=lowest'), true);
    assert.equal(iss.includes('DisableStartupPrompt=yes'), true);
    assert.equal(iss.includes('ExistingSetupPresent'), true);
    assert.equal(iss.includes('installer-version.json'), true);
    assert.equal(iss.includes('Excludes:'), true);
    assert.equal(iss.includes('post-install.mjs'), true);
    assert.equal(stage.includes('post-install.mjs'), true);
  });

  it('preserves setup.json, data/, and license-activation.json across a simulated upgrade', () => {
    const root = mkdtempSync(join(tmpdir(), 'sov-upgrade-'));
    const localApp = mkdtempSync(join(tmpdir(), 'sov-localapp-'));
    try {
      mkdirSync(join(root, 'data', 'sovereign-accounting'), { recursive: true });
      const setupBody = `${JSON.stringify(buildSetupJson({
        mode: 'join-firm',
        sharedFolder: 'D:\\FirmShare',
        installedAt: '2026-01-01T00:00:00.000Z',
      }), null, 2)}\n`;
      writeFileSync(join(root, 'setup.json'), setupBody, 'utf8');
      writeFileSync(join(localApp, 'setup.json'), setupBody, 'utf8');
      writeFileSync(join(root, 'license-activation.json'), '{"keep":"root-license"}\n', 'utf8');
      writeFileSync(join(root, 'data', 'sovereign-accounting', 'license-activation.json'), '{"keep":"data-license"}\n', 'utf8');
      writeFileSync(join(root, 'data', 'sovereign-accounting', 'books.sqlite'), 'preserve-books', 'utf8');
      const before = snapshotUserData(root, localApp);

      const first = runPostInstall({
        installRoot: root,
        localAppRoot: localApp,
        tag: 'installer-v0.2.0',
        version: '0.2.0',
        mode: 'main-firm',
        installedAt: '2026-12-28T00:00:00.000Z',
      });
      assert.equal(first.setup.wroteSetup, false);
      const afterUpgrade = snapshotUserData(root, localApp);
      assert.deepEqual(afterUpgrade, before);
      const versionDoc = JSON.parse(readFileSync(join(root, 'installer-version.json'), 'utf8')) as { tag: string; version: string };
      assert.equal(versionDoc.tag, 'installer-v0.2.0');
      assert.equal(versionDoc.version, '0.2.0');

      const upgraded = runPostInstall({
        installRoot: root,
        localAppRoot: localApp,
        tag: 'installer-v0.2.1',
        version: '0.2.0',
        mode: 'main-firm',
      });
      assert.equal(upgraded.setup.wroteSetup, false);
      assert.deepEqual(snapshotUserData(root, localApp), before);
      const versionAfter = JSON.parse(readFileSync(join(root, 'installer-version.json'), 'utf8')) as { tag: string };
      assert.equal(versionAfter.tag, 'installer-v0.2.1');
    } finally {
      rmSync(root, { recursive: true, force: true });
      rmSync(localApp, { recursive: true, force: true });
    }
  });

  it('writes a default setup.json only on a true fresh install', () => {
    const root = mkdtempSync(join(tmpdir(), 'sov-fresh-'));
    try {
      const result = runPostInstall({
        installRoot: root,
        tag: 'installer-v0.2.1',
        version: '0.2.0',
        mode: 'main-firm',
        installedAt: '2026-12-28T00:00:00.000Z',
      });
      assert.equal(result.setup.wroteSetup, true);
      const setup = JSON.parse(readFileSync(join(root, 'setup.json'), 'utf8')) as { mode: string };
      assert.equal(setup.mode, 'main-firm');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('keeps the Windows installer workflow least-privilege except for the publish job', () => {
    const workflow = readText(join(ROOT, '.github/workflows/build-windows-installer.yml'));
    assert.equal(workflow.includes('permissions:\n  contents: read'), true);
    assert.equal(/^permissions:\n {2}contents: write/m.test(workflow), false);
    assert.equal(workflow.includes('publish-prerelease:'), true);
    assert.equal(workflow.includes('contents: write'), true);
    assert.equal(workflow.includes('GH_REPO: ${{ github.repository }}'), true);
    assert.equal(workflow.includes('node installer/windows/release-assets.mjs publish dist-installer'), true);
  });
});
