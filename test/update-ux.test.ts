import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  BUILD_AGE_HINT_DAYS,
  TOOL_RELEASE_DATE,
  buildAgeDays,
  buildAgeHintLine,
  isAgeHintSuppressed,
  parseIsoDateUtc,
} from '../src/cli/update-notice.ts';
import {
  applyUpdate,
  classifyInstallPath,
  detectInstallMode,
  detectLocalPackageManager,
  isGlobalInstall,
  spawnTarget,
  upgradeCommandFor,
} from '../src/cli/self-update.ts';
import { runUpdateCli } from '../src/cli/update-command.ts';
import type { CheckUpdateIo, CheckUpdateOptions } from '../src/cli/check-update.ts';

function makeIo(): { io: CheckUpdateIo; out: string[]; err: string[] } {
  const out: string[] = [];
  const err: string[] = [];
  return {
    io: {
      out: (t) => out.push(t),
      err: (t) => err.push(t),
    },
    out,
    err,
  };
}

function mockGet(version: string, status = 200): NonNullable<CheckUpdateOptions['fetcher']> {
  return () => Promise.resolve({ status, text: () => Promise.resolve(JSON.stringify({ version })) });
}

describe('offline build-age hint (update-notice)', () => {
  it('parses valid ISO dates and rejects malformed or impossible calendar dates', () => {
    assert.equal(parseIsoDateUtc('2026-12-24'), Date.UTC(2026, 11, 24));
    assert.equal(parseIsoDateUtc('2024-02-29'), Date.UTC(2024, 1, 29));
    assert.equal(parseIsoDateUtc('2026-02-29'), null);
    assert.equal(parseIsoDateUtc('2026-02-30'), null);
    assert.equal(parseIsoDateUtc('2026-13-01'), null);
    assert.equal(parseIsoDateUtc('bad-date'), null);
  });

  it('computes build age in whole UTC days and returns null on invalid inputs', () => {
    assert.equal(buildAgeDays('2026-12-24', new Date('2026-12-24T12:00:00Z')), 0);
    assert.equal(buildAgeDays('2026-12-24', new Date('2027-03-24T00:00:00Z')), 90);
    assert.equal(buildAgeDays('2026-12-24', new Date('2027-03-25T00:00:00Z')), 91);
    assert.equal(buildAgeDays('bad', new Date('2027-03-25T00:00:00Z')), null);
    assert.equal(buildAgeDays('2026-12-24', new Date(Number.NaN)), null);
  });

  it('emits one neutral stderr line after 90 days on interactive TTY and suppresses otherwise', () => {
    assert.match(TOOL_RELEASE_DATE, /^\d{4}-\d{2}-\d{2}$/);
    assert.equal(BUILD_AGE_HINT_DAYS, 90);

    const base = {
      toolName: 'sovereign-accounting',
      version: '0.0.0',
      releaseDate: '2026-12-24',
      now: new Date('2027-03-25T00:00:00Z'),
      isStderrTty: true,
      argv: [] as string[],
      env: {} as Record<string, string | undefined>,
    };

    assert.equal(buildAgeHintLine({ ...base, now: new Date('2027-03-24T23:59:59Z') }), null);
    assert.equal(
      buildAgeHintLine(base),
      'Note: sovereign-accounting 0.0.0 is over 90 days old. Run "sovereign-accounting check-update" to check npm.',
    );
    assert.equal(buildAgeHintLine({ ...base, isStderrTty: false }), null);
    assert.equal(buildAgeHintLine({ ...base, env: { CI: 'true' } }), null);
    assert.equal(buildAgeHintLine({ ...base, env: { NO_UPDATE_NOTIFIER: '1' } }), null);
    assert.equal(buildAgeHintLine({ ...base, argv: ['--json'] }), null);
    assert.equal(buildAgeHintLine({ ...base, argv: ['--quiet'] }), null);
    assert.equal(buildAgeHintLine({ ...base, argv: ['--format=json'] }), null);
    assert.equal(buildAgeHintLine({ ...base, argv: ['--format', 'json'] }), null);
    assert.equal(buildAgeHintLine({ ...base, releaseDate: 'invalid' }), null);
    assert.equal(isAgeHintSuppressed({ isStderrTty: true, argv: ['--format', 'text'], env: { CI: 'false', NO_UPDATE_NOTIFIER: '0' } }), false);
  });
});

describe('install-mode detection and self-update', () => {
  it('classifies npx and global pnpm/yarn/bun paths across POSIX and Windows', () => {
    assert.equal(classifyInstallPath('/home/u/.npm/_npx/abc/node_modules/sovereign-accounting/dist/cli/bin.js'), 'npx');
    assert.equal(classifyInstallPath('/home/u/.pnpm-global/5/node_modules/sovereign-accounting/dist/cli/bin.js'), 'global-pnpm');
    assert.equal(classifyInstallPath('c:/users/u/appdata/local/pnpm/global/5/node_modules/sovereign-accounting/dist/cli/bin.js'), 'global-pnpm');
    assert.equal(classifyInstallPath('/home/u/.config/yarn/global/node_modules/sovereign-accounting/dist/cli/bin.js'), 'global-yarn');
    assert.equal(classifyInstallPath('/home/u/.bun/install/global/node_modules/sovereign-accounting/dist/cli/bin.js'), 'global-bun');
    assert.equal(classifyInstallPath('/work/app/node_modules/sovereign-accounting/dist/cli/bin.js'), null);
  });

  it('detects global prefixes, POSIX/Windows node_modules, local checkouts, and unknown paths', () => {
    assert.equal(detectInstallMode({ scriptPath: undefined, env: {} }), 'unknown');
    assert.equal(
      detectInstallMode({
        scriptPath: '/opt/npm/lib/node_modules/sovereign-accounting/dist/cli/bin.js',
        env: { npm_config_prefix: '/opt/npm/' },
        realpath: (p) => p,
        exists: () => false,
      }),
      'global-npm',
    );
    assert.equal(
      detectInstallMode({
        scriptPath: 'C:\\Users\\u\\AppData\\Roaming\\npm\\node_modules\\sovereign-accounting\\dist\\cli\\bin.js',
        env: { npm_config_prefix: 'C:\\Users\\u\\AppData\\Roaming\\npm' },
        realpath: (p) => p,
        exists: () => false,
      }),
      'global-npm',
    );
    assert.equal(
      detectInstallMode({
        scriptPath: '/usr/local/lib/node_modules/sovereign-accounting/dist/cli/bin.js',
        env: {},
        realpath: (p) => p,
        exists: () => false,
      }),
      'global-npm',
    );
    assert.equal(
      detectInstallMode({
        scriptPath: '/work/app/node_modules/sovereign-accounting/dist/cli/bin.js',
        env: {},
        realpath: (p) => p,
        exists: (p) => p === '/work/app/package.json',
      }),
      'local',
    );
    assert.equal(
      detectInstallMode({
        scriptPath: 'C:\\work\\app\\node_modules\\sovereign-accounting\\dist\\cli\\bin.js',
        env: {},
        realpath: (p) => p,
        exists: (p) => p === 'C:\\work\\app\\package.json',
      }),
      'local',
    );
    assert.equal(
      detectInstallMode({
        scriptPath: '/custom/node_modules/sovereign-accounting/dist/cli/bin.js',
        env: {},
        realpath: (p) => p,
        exists: () => false,
      }),
      'global-npm',
    );
    assert.equal(
      detectInstallMode({
        scriptPath: '/work/repo/dist/cli/bin.js',
        env: {},
        realpath: (p) => p,
        exists: (p) => p === '/work/repo/package.json',
      }),
      'local',
    );
    assert.equal(
      detectInstallMode({
        scriptPath: '/tmp/orphan/bin.js',
        env: {},
        realpath: () => {
          throw new Error('ENOENT');
        },
        exists: () => false,
      }),
      'unknown',
    );
    assert.equal(
      detectInstallMode({
        scriptPath: 'node_modules/sovereign-accounting/dist/cli/bin.js',
        env: {},
        realpath: (p) => p,
        exists: () => false,
      }),
      'unknown',
    );
  });

  it('detects local package managers, builds commands, and spawns only for global installs', () => {
    assert.equal(detectLocalPackageManager(undefined), 'npm');
    assert.equal(
      detectLocalPackageManager(
        '/work/app/node_modules/sovereign-accounting/dist/cli/bin.js',
        (p) => p === '/work/app/package.json' || p === '/work/app/pnpm-lock.yaml',
      ),
      'pnpm',
    );
    assert.equal(
      detectLocalPackageManager(
        '/work/app/dist/cli/bin.js',
        (p) => p === '/work/app/package.json' || p === '/work/app/yarn.lock',
      ),
      'yarn',
    );
    assert.equal(
      detectLocalPackageManager(
        'C:\\work\\app\\dist\\cli\\bin.js',
        (p) => p === 'C:\\work\\app\\package.json' || p === 'C:\\work\\app\\bun.lock',
      ),
      'bun',
    );
    assert.equal(detectLocalPackageManager('/work/app/dist/cli/bin.js', () => false), 'npm');

    assert.equal(isGlobalInstall('global-npm'), true);
    assert.equal(isGlobalInstall('local'), false);
    assert.equal(upgradeCommandFor('global-npm', 'sovereign-accounting', 'npm').command, 'npm install -g sovereign-accounting@latest');
    assert.equal(upgradeCommandFor('global-pnpm', 'sovereign-accounting', 'npm').command, 'pnpm add -g sovereign-accounting@latest');
    assert.equal(upgradeCommandFor('global-yarn', 'sovereign-accounting', 'npm').command, 'yarn global add sovereign-accounting@latest');
    assert.equal(upgradeCommandFor('global-bun', 'sovereign-accounting', 'npm').command, 'bun add -g sovereign-accounting@latest');
    assert.equal(upgradeCommandFor('npx', 'sovereign-accounting', 'npm').command, 'npx sovereign-accounting@latest');
    assert.equal(upgradeCommandFor('local', 'sovereign-accounting', 'npm').command, 'npm install -D sovereign-accounting@latest');
    assert.equal(upgradeCommandFor('local', 'sovereign-accounting', 'pnpm').command, 'pnpm add -D sovereign-accounting@latest');
    assert.equal(upgradeCommandFor('local', 'sovereign-accounting', 'yarn').command, 'yarn add -D sovereign-accounting@latest');
    assert.equal(upgradeCommandFor('local', 'sovereign-accounting', 'bun').command, 'bun add -d sovereign-accounting@latest');

    assert.deepEqual(spawnTarget('npm', ['install', '-g', 'pkg@latest'], 'linux'), {
      file: 'npm',
      args: ['install', '-g', 'pkg@latest'],
    });
    assert.deepEqual(spawnTarget('npm', ['install', '-g', 'pkg@latest'], 'win32'), {
      file: 'cmd.exe',
      args: ['/d', '/s', '/c', 'npm.cmd', 'install', '-g', 'pkg@latest'],
    });

    const ok = applyUpdate({
      packageName: 'sovereign-accounting',
      installMode: 'global-npm',
      localManager: 'npm',
      dryRun: false,
      platform: 'linux',
      runner: () => ({ status: 0, stdout: '', stderr: '' }),
    });
    assert.equal(ok.applied, true);

    const fail = applyUpdate({
      packageName: 'sovereign-accounting',
      installMode: 'global-npm',
      localManager: 'npm',
      dryRun: false,
      platform: 'linux',
      runner: () => ({ status: 1, stdout: '', stderr: '' }),
    });
    assert.equal(fail.applied, false);
    assert.match(fail.error ?? '', /exit code 1/);
  });
});

describe('CLI update and check-update --apply commands', () => {
  const pkg = { name: 'sovereign-accounting', version: '0.0.0' };

  it('prints help and rejects unknown flags or --dry-run without --apply', async () => {
    const h1 = makeIo();
    assert.equal(await runUpdateCli('update', ['--help'], h1.io, { pkg, command: 'sa' }), 0);
    assert.match(h1.out.join(''), /Usage: sa update/);

    const h2 = makeIo();
    assert.equal(await runUpdateCli('check-update', ['-h'], h2.io, { pkg, command: 'sa' }), 0);
    assert.match(h2.out.join(''), /Usage: sa check-update/);

    const bad = makeIo();
    assert.equal(await runUpdateCli('update', ['--bogus'], bad.io, { pkg, command: 'sa' }), 2);
    assert.match(bad.err.join(''), /Unknown option for update: --bogus/);

    const badDry = makeIo();
    assert.equal(await runUpdateCli('check-update', ['--dry-run'], badDry.io, { pkg, command: 'sa' }), 2);
    assert.match(badDry.err.join(''), /--dry-run requires --apply/);
  });

  it('handles dry-run, json, global apply, runner failure, local refusal, and unpublished/error responses', async () => {
    const dry = makeIo();
    assert.equal(
      await runUpdateCli('update', ['--dry-run'], dry.io, {
        pkg,
        fetcher: mockGet('1.0.0'),
        scriptPath: '/usr/local/lib/node_modules/sovereign-accounting/dist/cli/bin.js',
        env: {},
      }),
      0,
    );
    assert.match(dry.out.join(''), /Dry run: would run: npm install -g sovereign-accounting@latest/);

    const dryJson = makeIo();
    assert.equal(
      await runUpdateCli('check-update', ['--apply', '--dry-run', '--json'], dryJson.io, {
        pkg,
        fetcher: mockGet('1.0.0'),
        scriptPath: '/usr/local/lib/node_modules/sovereign-accounting/dist/cli/bin.js',
        env: {},
      }),
      0,
    );
    const parsed = JSON.parse(dryJson.out.join('')) as { update?: { installMode: string; dryRun: boolean; applied: boolean } };
    assert.equal(parsed.update?.installMode, 'global-npm');
    assert.equal(parsed.update?.dryRun, true);
    assert.equal(parsed.update?.applied, false);

    const ok = makeIo();
    assert.equal(
      await runUpdateCli('update', [], ok.io, {
        pkg,
        fetcher: mockGet('1.0.0'),
        scriptPath: '/usr/local/lib/node_modules/sovereign-accounting/dist/cli/bin.js',
        env: {},
        commandRunner: () => ({ status: 0, stdout: '', stderr: '' }),
      }),
      0,
    );
    assert.match(ok.out.join(''), /Updated with: npm install -g sovereign-accounting@latest/);

    const failText = makeIo();
    assert.equal(
      await runUpdateCli('update', [], failText.io, {
        pkg,
        fetcher: mockGet('1.0.0'),
        scriptPath: '/usr/local/lib/node_modules/sovereign-accounting/dist/cli/bin.js',
        env: {},
        commandRunner: () => ({ status: 1, stdout: '', stderr: 'EACCES' }),
      }),
      1,
    );
    assert.match(failText.err.join(''), /Update failed:/);

    const failJson = makeIo();
    assert.equal(
      await runUpdateCli('update', ['--json'], failJson.io, {
        pkg,
        fetcher: mockGet('1.0.0'),
        scriptPath: '/usr/local/lib/node_modules/sovereign-accounting/dist/cli/bin.js',
        env: {},
        commandRunner: () => ({ status: 1, stdout: '', stderr: 'EACCES' }),
      }),
      1,
    );
    assert.match((JSON.parse(failJson.out.join('')) as { update: { error: string } }).update.error, /EACCES/);

    const npxCase = makeIo();
    assert.equal(
      await runUpdateCli('update', [], npxCase.io, {
        pkg,
        fetcher: mockGet('1.0.0'),
        scriptPath: '/home/u/.npm/_npx/123/node_modules/sovereign-accounting/dist/cli/bin.js',
        env: {},
      }),
      0,
    );
    assert.match(npxCase.out.join(''), /This install is not modified automatically/);

    const unpub = makeIo();
    assert.equal(
      await runUpdateCli('update', [], unpub.io, {
        pkg,
        fetcher: mockGet('', 404),
      }),
      0,
    );
    assert.match(unpub.out.join(''), /no published version/i);

    const errJson = makeIo();
    assert.equal(
      await runUpdateCli('check-update', ['--json'], errJson.io, {
        pkg,
        fetcher: mockGet('', 500),
      }),
      2,
    );
  });
});
