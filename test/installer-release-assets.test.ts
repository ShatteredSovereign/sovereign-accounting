import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import {
  mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, truncateSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  publishInstaller, resolveInstaller, verifyBundle, writeChecksum,
  type Env, type Gh,
} from '../installer/windows/release-assets.mjs';

const SCRIPT = fileURLToPath(new URL('../installer/windows/release-assets.mjs', import.meta.url));
const ROOT = fileURLToPath(new URL('..', import.meta.url));
const REPO = 'example/releases';

interface Stored {
  id: number;
  name: string;
  content: Buffer;
  state: string;
}

const sha = (data: Buffer | string): string => createHash('sha256').update(data).digest('hex');

function tagEnv(version = '0.2.3'): Env {
  return { GITHUB_EVENT_NAME: 'push', GITHUB_REF_TYPE: 'tag', GITHUB_REF_NAME: 'installer-v' + version, GH_REPO: REPO };
}

function ok(data: string | Buffer = '') {
  return { status: 0, stdout: Buffer.isBuffer(data) ? data : Buffer.from(data), stderr: '' };
}

function failure(stderr: string) {
  return { status: 1, stdout: Buffer.alloc(0), stderr };
}

/** In-memory GitHub releases API; uploads never replace an existing asset. */
class FakeGitHub {
  exists: boolean;
  assets: Stored[] = [];
  writes: string[][] = [];
  nextId = 1;
  tag: string;
  fault: ((args: string[]) => ReturnType<Gh> | undefined) | undefined;
  afterWrite: (() => void) | undefined;

  constructor(exists = true, tag = 'installer-v0.2.3') {
    this.exists = exists;
    this.tag = tag;
  }

  add(name: string, content: Buffer | string): Stored {
    assert.equal(this.assets.some((a) => a.name === name), false, 'duplicate upload: ' + name);
    const asset = { id: this.nextId++, name, content: Buffer.from(content), state: 'uploaded' };
    this.assets.push(asset);
    return asset;
  }

  mirror(version = '0.2.3', content: Buffer | string = 'mirrored Tauri installer'): void {
    const name = 'Sovereign-Suite-Setup-' + version + '.exe';
    this.add(name, content);
    this.add(name + '.sha256', sha(content) + '  ' + name + '\n');
  }

  names(): string[] {
    return this.assets.map((a) => a.name);
  }

  snapshot(): Record<string, string> {
    return Object.fromEntries(this.assets.map((a) => [a.name, a.content.toString('base64')]));
  }

  run: Gh = (args, outputFile) => {
    const fault = this.fault?.(args);
    if (fault !== undefined) return fault;
    if (args[0] === 'api') return this.api(args, outputFile);
    if (args[0] === 'release' && (args[1] === 'create' || args[1] === 'upload')) {
      this.writes.push([...args]);
      assert.equal(args.includes('--clobber'), false);
      assert.equal(args[2], this.tag);
      assert.equal(args[args.indexOf('--repo') + 1], REPO);
      if (args[1] === 'create') {
        assert.equal(this.exists, false);
        this.exists = true;
      } else {
        assert.equal(this.exists, true);
      }
      for (const arg of args.slice(3)) {
        if (arg.startsWith('--')) break;
        this.add(basename(arg), readFileSync(arg));
      }
      this.afterWrite?.();
      return ok();
    }
    throw new Error('Unexpected gh call: ' + args.join(' '));
  };

  api(args: string[], outputFile?: string) {
    const endpoint = args[1] === '--include' ? args[2]! : args[1]!;
    const prefix = 'repos/' + REPO + '/releases/';
    assert.equal(endpoint.startsWith(prefix), true, endpoint);
    const route = endpoint.slice(prefix.length);
    if (route === 'tags/' + this.tag) {
      if (!this.exists) {
        return { status: 1, stdout: Buffer.from('HTTP/2.0 404 Not Found\r\n\r\n{"message":"Not Found"}'), stderr: 'gh: Not Found (HTTP 404)' };
      }
      return ok('HTTP/2.0 200 OK\r\n\r\n' + JSON.stringify({ id: 42, tag_name: this.tag, draft: false }));
    }
    const list = /^42\/assets\?per_page=100&page=([0-9]+)$/.exec(route);
    if (list !== null) {
      const page = Number(list[1]);
      return ok(JSON.stringify(this.assets.slice((page - 1) * 100, page * 100).map((a) => ({
        id: a.id, name: a.name, size: a.content.length, state: a.state, digest: 'sha256:' + sha(a.content),
      }))));
    }
    const download = /^assets\/([0-9]+)$/.exec(route);
    if (download !== null && outputFile !== undefined) {
      const asset = this.assets.find((a) => a.id === Number(download[1]));
      assert.ok(asset);
      writeFileSync(outputFile, asset.content, { flag: 'wx' });
      return ok();
    }
    throw new Error('Unexpected API call: ' + args.join(' '));
  }
}

describe('Windows installer release assets', () => {
  let temp: string;
  let dir: string;
  const info = resolveInstaller(tagEnv());

  beforeEach(() => {
    temp = mkdtempSync(join(tmpdir(), 'installer-release-test-'));
    dir = join(temp, 'dist-installer');
    mkdirSync(dir);
  });
  afterEach(() => {
    rmSync(temp, { recursive: true, force: true });
  });

  function bundle(version = '0.2.3', content: Buffer | string = 'locally built Inno installer') {
    const target = resolveInstaller(tagEnv(version));
    writeFileSync(join(dir, target.exe), content);
    writeChecksum(dir, target);
    return target;
  }

  it('resolves tag pushes, manual dispatches and pull request defaults', () => {
    assert.deepEqual(info, { tag: 'installer-v0.2.3', version: '0.2.3', exe: 'Sovereign-Suite-Setup-0.2.3.exe' });
    assert.equal(resolveInstaller({ ...tagEnv(), INPUT_RELEASE_TAG: 'installer-v0.2.0' }).version, '0.2.3');
    const manual = { GITHUB_EVENT_NAME: 'workflow_dispatch', GITHUB_REF_TYPE: 'branch' };
    assert.equal(resolveInstaller({ ...manual, INPUT_RELEASE_TAG: 'installer-v10.20.30' }).version, '10.20.30');
    assert.equal(resolveInstaller({ ...manual, INPUT_RELEASE_TAG: '' }).version, '0.2.0');
    assert.equal(resolveInstaller({ GITHUB_EVENT_NAME: 'pull_request', GITHUB_REF_TYPE: 'branch' }).version, '0.2.0');
  });

  it('rejects malformed and hostile tags before contacting GitHub', () => {
    const bad = [
      '', 'v0.2.3', 'installer-v', 'installer-v0.2', 'installer-v01.2.3', 'installer-v65536.0.0',
      'installer-v0.2.3\n', 'installer-v0.2.3\r', ' installer-v0.2.3', 'installer-v0.2.3/../../x',
      'installer-v0.2.3;touch pwned', 'installer-v$(id)', 'installer-v0.2.3"', 'installer-v０.２.３',
      'installer-v0.2.3\u200b', 'installer-v__proto__', 'installer-v0.2.3-beta',
      'installer-v' + '9'.repeat(100000),
    ];
    let calls = 0;
    const gh: Gh = () => { calls++; throw new Error('unexpected call'); };
    for (const tag of bad) {
      assert.throws(() => publishInstaller({ ...tagEnv(), GITHUB_REF_NAME: tag }, dir, gh), /Installer tag must be/);
    }
    for (let i = 0; i < 2000; i++) {
      assert.equal(resolveInstaller(tagEnv('1.2.' + String(i))).version, '1.2.' + String(i));
    }
    assert.equal(calls, 0);
  });

  it('creates a new versioned prerelease and is idempotent on rerun', () => {
    bundle('0.2.4');
    const gh = new FakeGitHub(false, 'installer-v0.2.4');
    publishInstaller(tagEnv('0.2.4'), dir, gh.run);
    assert.deepEqual(gh.names(), ['Sovereign-Suite-Setup-0.2.4.exe', 'SHA256SUMS.txt']);
    assert.equal(gh.writes[0]!.includes('--prerelease'), true);
    assert.equal(gh.assets[1]!.content.toString(), sha('locally built Inno installer') + '  Sovereign-Suite-Setup-0.2.4.exe\n');
    const before = gh.snapshot();
    publishInstaller(tagEnv('0.2.4'), dir, gh.run);
    assert.deepEqual(gh.snapshot(), before);
    assert.equal(gh.writes.length, 1);
  });

  it('preserves the mirrored installer and its checksum for installer-v0.2.3', () => {
    bundle();
    const gh = new FakeGitHub();
    gh.mirror();
    const before = gh.snapshot();
    publishInstaller(tagEnv(), dir, gh.run);
    publishInstaller(tagEnv(), dir, gh.run);
    assert.deepEqual(gh.snapshot(), before);
    assert.deepEqual(gh.writes, []);
  });

  it('generates a missing checksum from the mirrored installer, not the local build', () => {
    bundle();
    const gh = new FakeGitHub();
    gh.add(info.exe, 'different mirrored bytes');
    publishInstaller(tagEnv(), dir, gh.run);
    assert.deepEqual(gh.names(), [info.exe, 'SHA256SUMS.txt']);
    assert.equal(gh.assets[0]!.content.toString(), 'different mirrored bytes');
    assert.equal(gh.assets[1]!.content.toString(), sha('different mirrored bytes') + '  ' + info.exe + '\n');
  });

  it('uploads only the matching installer to an existing empty release on manual dispatch', () => {
    bundle();
    const gh = new FakeGitHub();
    gh.add('release-notes.txt', 'notes');
    publishInstaller({
      GITHUB_EVENT_NAME: 'workflow_dispatch', GITHUB_REF_TYPE: 'branch',
      INPUT_RELEASE_TAG: info.tag, GH_REPO: REPO,
    }, dir, gh.run);
    assert.deepEqual(gh.names(), ['release-notes.txt', info.exe, 'SHA256SUMS.txt']);
    assert.equal(gh.assets[2]!.content.toString(), sha('locally built Inno installer') + '  ' + info.exe + '\n');
  });

  it('refuses legacy 0.2.0 artifacts for a newer release', () => {
    bundle('0.2.0');
    const gh = new FakeGitHub();
    gh.mirror();
    const before = gh.snapshot();
    assert.throws(() => publishInstaller(tagEnv(), dir, gh.run), /Expected only/);
    assert.deepEqual(gh.snapshot(), before);
    assert.deepEqual(gh.writes, []);
  });

  it('rejects conflicting existing assets without changing anything', () => {
    bundle();
    for (const name of ['Sovereign-Suite-Setup-0.2.0.exe', 'sovereign-suite-setup-0.2.3.EXE', 'Sovereign-Suite-Setup-0.2.0.exe.sha256', 'setup.msi']) {
      const gh = new FakeGitHub();
      gh.mirror();
      gh.add(name, 'old');
      const before = gh.snapshot();
      assert.throws(() => publishInstaller(tagEnv(), dir, gh.run), /conflicting asset/);
      assert.deepEqual(gh.snapshot(), before);
      assert.deepEqual(gh.writes, []);
    }
  });

  it('rejects stale or orphaned checksums and accepts valid CRLF checksums', () => {
    bundle();
    const stale = new FakeGitHub();
    stale.mirror();
    stale.add('SHA256SUMS.txt', sha('old') + '  Sovereign-Suite-Setup-0.2.0.exe\n');
    assert.throws(() => publishInstaller(tagEnv(), dir, stale.run), /Checksum manifest does not match/);
    assert.deepEqual(stale.writes, []);

    const orphan = new FakeGitHub();
    orphan.add('SHA256SUMS.txt', sha('old') + '  ' + info.exe + '\n');
    assert.throws(() => publishInstaller(tagEnv(), dir, orphan.run), /has a checksum but no/);
    assert.deepEqual(orphan.writes, []);

    const crlf = new FakeGitHub();
    crlf.add(info.exe, 'mirror');
    crlf.add('SHA256SUMS.txt', sha('mirror') + '  ' + info.exe + '\r\n');
    publishInstaller(tagEnv(), dir, crlf.run);
    assert.deepEqual(crlf.writes, []);
  });

  it('fails closed on GitHub errors instead of creating a release', () => {
    bundle();
    for (const status of [401, 403, 429, 500, 502]) {
      const gh = new FakeGitHub(false);
      gh.fault = () => ({ status: 1, stdout: Buffer.from('HTTP/2.0 ' + String(status) + ' Error\n\n{}'), stderr: 'failure' });
      assert.throws(() => publishInstaller(tagEnv(), dir, gh.run), /failed/);
      assert.deepEqual(gh.writes, []);
    }
    const gh = new FakeGitHub(false);
    gh.fault = () => failure('network error');
    assert.throws(() => publishInstaller(tagEnv(), dir, gh.run), /failed/);
    gh.fault = () => ok('HTTP/2.0 200 OK\n\nnot json');
    assert.throws(() => publishInstaller(tagEnv(), dir, gh.run), SyntaxError);
    assert.deepEqual(gh.writes, []);
  });

  it('fails when a download or upload fails and recovers on rerun', () => {
    bundle();
    const mirrored = new FakeGitHub();
    mirrored.mirror();
    mirrored.fault = (args) => args[1]?.includes('/releases/assets/') ? failure('download failed') : undefined;
    assert.throws(() => publishInstaller(tagEnv(), dir, mirrored.run), /download failed/);
    assert.deepEqual(mirrored.writes, []);

    const partial = new FakeGitHub();
    partial.fault = (args) => args[1] === 'upload' && args.some((a) => a.endsWith('SHA256SUMS.txt'))
      ? failure('upload failed') : undefined;
    assert.throws(() => publishInstaller(tagEnv(), dir, partial.run), /upload failed/);
    assert.deepEqual(partial.names(), [info.exe]);
    partial.fault = undefined;
    publishInstaller(tagEnv(), dir, partial.run);
    assert.deepEqual(partial.names(), [info.exe, 'SHA256SUMS.txt']);
  });

  it('detects concurrent changes and corrupted downloads', () => {
    bundle();
    const gh = new FakeGitHub();
    gh.afterWrite = () => {
      if (!gh.names().includes('Sovereign-Suite-Setup-0.2.0.exe')) gh.add('Sovereign-Suite-Setup-0.2.0.exe', 'legacy');
    };
    assert.throws(() => publishInstaller(tagEnv(), dir, gh.run), /conflicting asset/);

    const corrupt = new FakeGitHub();
    corrupt.mirror();
    const wrapped: Gh = (args, output) => {
      const result = corrupt.run(args, output);
      if (output !== undefined) writeFileSync(output, 'corrupted');
      return result;
    };
    assert.throws(() => publishInstaller(tagEnv(), dir, wrapped), /mismatch/);
    assert.deepEqual(corrupt.writes, []);

    const incomplete = new FakeGitHub();
    incomplete.mirror();
    incomplete.assets[0]!.state = 'starter';
    assert.throws(() => publishInstaller(tagEnv(), dir, incomplete.run), /Invalid release asset state/);
  });

  it('checks every page of release assets and fails on unbounded pagination', () => {
    bundle();
    const gh = new FakeGitHub();
    for (let i = 0; i < 205; i++) gh.add('note-' + String(i) + '.txt', 'note');
    gh.mirror();
    publishInstaller(tagEnv(), dir, gh.run);
    gh.add('Sovereign-Suite-Setup-0.2.0.exe', 'legacy');
    assert.throws(() => publishInstaller(tagEnv(), dir, gh.run), /conflicting asset/);

    let pages = 0;
    const endless = new FakeGitHub();
    endless.fault = (args) => {
      if (!args[1]?.includes('/42/assets')) return undefined;
      pages++;
      return ok(JSON.stringify(Array.from({ length: 100 }, (_, i) => ({
        id: pages * 100 + i + 1, name: 'n-' + String(pages) + '-' + String(i), size: 1, state: 'uploaded',
      }))));
    };
    assert.throws(() => publishInstaller(tagEnv(), dir, endless.run), /pagination limit/);
    assert.equal(pages, 11);

    const malformed = new FakeGitHub();
    malformed.fault = (args) => args[1]?.includes('/42/assets') ? ok('{"assets":[]}') : undefined;
    assert.throws(() => publishInstaller(tagEnv(), dir, malformed.run), /Malformed release asset list/);
  });

  it('rejects altered, empty, missing and oversized local files', () => {
    bundle();
    const sums = join(dir, 'SHA256SUMS.txt');
    const original = readFileSync(sums, 'utf8');
    writeFileSync(join(dir, info.exe), 'tampered');
    assert.throws(() => verifyBundle(dir, info), /Checksum manifest does not match/);
    writeFileSync(sums, 'x'.repeat(5000));
    assert.throws(() => verifyBundle(dir, info), /Invalid file size/);
    writeFileSync(sums, original + original);
    assert.throws(() => verifyBundle(dir, info), /Checksum manifest does not match/);
    writeFileSync(sums, original);
    writeFileSync(join(dir, info.exe), '');
    assert.throws(() => verifyBundle(dir, info), /Invalid file size/);
    rmSync(join(dir, info.exe));
    assert.throws(() => verifyBundle(dir, info), /Expected only/);
    writeFileSync(join(dir, info.exe), 'locally built Inno installer');
    truncateSync(join(dir, info.exe), 2 * 1024 * 1024 * 1024);
    assert.throws(() => verifyBundle(dir, info), /Invalid file size/);
  });

  it('rejects symbolic links', () => {
    const outside = join(temp, 'outside.exe');
    writeFileSync(outside, 'outside');
    const linkedDir = join(temp, 'linked');
    symlinkSync(dir, linkedDir, process.platform === 'win32' ? 'junction' : 'dir');
    assert.throws(() => writeChecksum(linkedDir, info), /Not a regular installer directory/);
    if (process.platform === 'win32') {
      // Creating file symlinks on Windows requires additional privileges; a directory
      // at the executable path still exercises rejection of non-regular entries.
      mkdirSync(join(dir, info.exe));
    } else {
      symlinkSync(outside, join(dir, info.exe));
    }
    assert.throws(() => writeChecksum(dir, info), /Not a regular file/);
    assert.deepEqual(readdirSync(dir), [info.exe]);
    rmSync(join(dir, info.exe), { recursive: true });
    bundle();
    rmSync(join(dir, 'SHA256SUMS.txt'));
    if (process.platform === 'win32') mkdirSync(join(dir, 'SHA256SUMS.txt'));
    else symlinkSync(outside, join(dir, 'SHA256SUMS.txt'));
    assert.throws(() => verifyBundle(dir, info), /Not a regular file/);
  });

  it('does not publish from pull requests or with an invalid repository', () => {
    bundle();
    const gh = new FakeGitHub(false);
    assert.throws(() => publishInstaller({ ...tagEnv(), GITHUB_EVENT_NAME: 'pull_request' }, dir, gh.run), /only allowed/);
    assert.throws(() => publishInstaller({ ...tagEnv(), GITHUB_REF_TYPE: 'branch' }, dir, gh.run), /requires an installer tag/);
    assert.throws(() => publishInstaller({ ...tagEnv(), GH_REPO: 'example/..' }, dir, gh.run), /Invalid GH_REPO/);
    assert.deepEqual(gh.writes, []);
  });

  it('runs the command-line steps and publishes through a gh subprocess', () => {
    writeFileSync(join(dir, info.exe), 'cli installer');
    const output = join(temp, 'github-output');
    const store = join(temp, 'remote');
    mkdirSync(store);
    const env = { ...process.env, ...tagEnv(), INPUT_RELEASE_TAG: '', GITHUB_OUTPUT: output, FAKE_RELEASE_DIR: store };

    const resolved = spawnSync(process.execPath, [SCRIPT, 'resolve'], { env, encoding: 'utf8' });
    assert.equal(resolved.status, 0, resolved.stderr);
    assert.equal(readFileSync(output, 'utf8'), 'tag=installer-v0.2.3\nversion=0.2.3\nexe=Sovereign-Suite-Setup-0.2.3.exe\n');
    const checksum = spawnSync(process.execPath, [SCRIPT, 'checksum', dir], { env, encoding: 'utf8' });
    assert.equal(checksum.status, 0, checksum.stderr);
    assert.deepEqual(readdirSync(dir).sort(), ['SHA256SUMS.txt', info.exe]);
    const invalid = spawnSync(process.execPath, [SCRIPT, 'resolve'], {
      env: { ...env, GITHUB_REF_NAME: 'installer-vbad' }, encoding: 'utf8',
    });
    assert.equal(invalid.status, 1);

    const fake = join(temp, 'fake-gh.cjs');
    const fakeSource = [
      "const fs = require('fs');",
      "const path = require('path');",
      "const crypto = require('crypto');",
      "const args = process.argv.slice(2);",
      "const store = process.env.FAKE_RELEASE_DIR;",
      "if (args[0] === 'api' && args[1] === '--include') {",
      "  if (!fs.existsSync(path.join(store, 'created'))) {",
      "    process.stdout.write('HTTP/2.0 404 Not Found\\n\\n{}');",
      "    process.exit(1);",
      "  }",
      "  process.stdout.write('HTTP/2.0 200 OK\\n\\n' + JSON.stringify({id:42, tag_name:'installer-v0.2.3', draft:false}));",
      "} else if (args[0] === 'api' && args[1].includes('/releases/assets/')) {",
      "  const id = Number(args[1].split('/').pop());",
      "  const files = fs.readdirSync(store).filter(n => n !== 'created');",
      "  process.stdout.write(fs.readFileSync(path.join(store, files[id - 1])));",
      "} else if (args[0] === 'api') {",
      "  const files = fs.readdirSync(store).filter(n => n !== 'created');",
      "  process.stdout.write(JSON.stringify(files.map((name, i) => {",
      "    const data = fs.readFileSync(path.join(store, name));",
      "    return {id:i+1, name, size:data.length, state:'uploaded', digest:'sha256:'+crypto.createHash('sha256').update(data).digest('hex')};",
      "  })));",
      "} else if (args[0] === 'release' && args[1] === 'create') {",
      "  for (const file of args.slice(3)) {",
      "    if (file.startsWith('--')) break;",
      "    fs.copyFileSync(file, path.join(store, path.basename(file)));",
      "  }",
      "  fs.writeFileSync(path.join(store, 'created'), '');",
      "} else { process.exit(2); }",    ].join("\n");
    writeFileSync(fake, fakeSource);
    const preload = join(temp, 'preload.cjs');
    const preloadSource = [
      "const cp = require('child_process');",
      "const original = cp.spawnSync;",
      "cp.spawnSync = function(command, args, options) {",
      "  if (command !== 'gh') throw new Error('unexpected executable: ' + command);",
      "  return original.call(this, process.execPath, [process.env.FAKE_GH, ...args], options);",
      "};",
      "require('module').syncBuiltinESMExports();",    ].join("\n");
    writeFileSync(preload, preloadSource);
    const publish = () => spawnSync(process.execPath, ['--require', preload, SCRIPT, 'publish', dir], {
      env: { ...env, FAKE_GH: fake }, encoding: 'utf8',
    });
    const published = publish();
    assert.equal(published.status, 0, published.stdout + published.stderr);
    assert.deepEqual(readdirSync(store).sort(), ['SHA256SUMS.txt', info.exe, 'created']);
    assert.equal(readFileSync(join(store, 'SHA256SUMS.txt'), 'utf8'), sha('cli installer') + '  ' + info.exe + '\n');
    const rerun = publish();
    assert.equal(rerun.status, 0, rerun.stdout + rerun.stderr);
  });

  it('wires the workflow and Inno Setup to the resolved version', () => {
    const read = (name: string) => readFileSync(join(ROOT, name), 'utf8').replace(/\r\n/g, '\n');
    const workflow = read('.github/workflows/build-windows-installer.yml');
    const iss = read('installer/windows/sovereign-suite.iss');
    const smoke = read('installer/windows/smoke-test.ps1');
    assert.equal(workflow.includes('Sovereign-Suite-Setup-0.2.0'), false);
    assert.equal(workflow.includes('--clobber'), false);
    assert.equal(workflow.includes('"/DInstallerVersion=$env:INSTALLER_VERSION"'), true);
    assert.equal(iss.includes('OutputBaseFilename=Sovereign-Suite-Setup-{#InstallerVersion}'), true);
    assert.equal(iss.includes('AppVersion={#InstallerVersion}'), true);
    assert.equal(smoke.includes('Sovereign-Suite-Setup-$InstallerVersion.exe'), true);
  });
});
