import { strict as assert } from 'node:assert';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { pathToFileURL } from 'node:url';
import { isVersionRequest, packageVersion } from '../src/cli/version.ts';

const root = join(import.meta.dirname, '..');
const pkgVersion = (JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { version: string }).version;

function runBin(args: string[]): { status: number | null; stdout: string; stderr: string } {
  const bin = join(root, 'src', 'cli', 'bin.ts');
  const r = spawnSync(process.execPath, [bin, ...args], { cwd: root, encoding: 'utf8' });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr };
}

describe('sa --version and -v', () => {
  it('reads the version from package.json', () => {
    assert.equal(packageVersion(), pkgVersion);
    assert.match(packageVersion(), /^[0-9]+\.[0-9]+\.[0-9]+/);
  });

  it('recognises only --version or -v as the first argument', () => {
    assert.equal(isVersionRequest(['--version']), true);
    assert.equal(isVersionRequest(['-v']), true);
    assert.equal(isVersionRequest(['--version', '--json']), true);
    for (const args of [[], ['status'], ['--help'], ['-h'], ['version'], ['--Version'], ['-V'], ['status', '--version'], ['--', '-v']]) {
      assert.equal(isVersionRequest(args), false, JSON.stringify(args));
    }
  });

  for (const flag of ['--version', '-v']) {
    it(`${flag} prints the package version and exits 0`, () => {
      const r = runBin([flag]);
      assert.equal(r.status, 0);
      assert.equal(r.stdout, `${pkgVersion}\n`);
      assert.equal(r.stderr, '');
    });
  }

  it('does not need or create a books file', () => {
    const r = runBin(['--version']);
    assert.equal(r.status, 0);
    assert.equal(existsSync(join(root, 'books.sqlite')), false);
  });

  it('--version after a command is still an unknown option (usage error, exit 2)', () => {
    const r = runBin(['status', '--version']);
    assert.equal(r.status, 2);
    assert.equal(r.stdout, '');
  });

  it('--help lists --version and -v', () => {
    const r = runBin(['--help']);
    assert.equal(r.status, 0);
    assert.match(r.stdout, /--version, -v/);
  });

  it('the built bin prints the same version as the sources', async () => {
    const built = join(root, 'dist', 'cli', 'bin.js');
    if (!existsSync(built)) return; // build runs separately in verify; the source run above covers the logic
    const r = spawnSync(process.execPath, [built, '-v'], { cwd: root, encoding: 'utf8' });
    assert.equal(r.status, 0);
    assert.equal(r.stdout, `${pkgVersion}\n`);
    const mod = (await import(pathToFileURL(join(root, 'src', 'cli', 'version.ts')).href)) as { packageVersion(): string };
    assert.equal(mod.packageVersion(), pkgVersion);
  });
});
