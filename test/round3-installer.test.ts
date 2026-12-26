import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import {
  INSTALLER_SCHEMA_VERSION,
  INSTALLER_TARGETS,
  buildInstallerPlan,
  computeFileSha256Safe,
  createReleaseChecksums,
  getSigningHookForTarget,
  isInstallerTarget,
  renderLauncherFiles,
  verifyReleaseChecksums,
} from '../src/installer/index.ts';

function makeTmpDir(): string {
  return mkdtempSync(join(tmpdir(), 'sov-installer-test-'));
}

describe('Round 3 — One-Click Signed Desktop Installer Packaging & Verification', () => {
  it('builds deterministic manifests and signing hooks for all 5 OS/arch targets', () => {
    assert.equal(INSTALLER_TARGETS.length, 5);
    assert.equal(isInstallerTarget('win32-x64'), true);
    assert.equal(isInstallerTarget('solaris-sparc'), false);

    for (const target of INSTALLER_TARGETS) {
      const plan = buildInstallerPlan({ target, appVersion: '0.1.0' });
      assert.equal(plan.schemaVersion, INSTALLER_SCHEMA_VERSION);
      assert.equal(plan.loopbackHost, '127.0.0.1');
      assert.equal(plan.telemetryEnabled, false);
      assert.ok(plan.signingHook.requiredEnvVars.length >= 1);
      assert.equal(plan.signingHook.method, getSigningHookForTarget(target).method);

      const files = renderLauncherFiles(target, '0.1.0');
      assert.equal(files.size, 2);
      for (const content of files.values()) {
        assert.ok(content.length > 20);
      }
    }

    assert.throws(() => buildInstallerPlan({ target: 'bad' as never, appVersion: '0.1.0' }));
    assert.throws(() => buildInstallerPlan({ target: 'linux-x64', appVersion: 'not-semver' }));
    assert.throws(() => renderLauncherFiles('linux-x64', 'bad'));
  });

  it('generates and verifies SHA256SUMS.txt fail-closed across staged launcher bundles', () => {
    const dir = makeTmpDir();
    try {
      const files = renderLauncherFiles('darwin-arm64', '0.1.0');
      const relPaths: string[] = [];
      for (const [rel, content] of files.entries()) {
        const dest = join(dir, rel);
        mkdirSync(dirname(dest), { recursive: true });
        writeFileSync(dest, content, 'utf8');
        relPaths.push(rel);
      }

      const { checksumsText, artifacts } = createReleaseChecksums(dir, relPaths);
      assert.equal(artifacts.length, 2);
      const ok = verifyReleaseChecksums(dir, checksumsText);
      assert.equal(ok.ok, true);
      assert.equal(ok.verifiedCount, 2);
      assert.equal(ok.failures.length, 0);

      // Tamper with one file -> DIGEST_MISMATCH
      writeFileSync(join(dir, relPaths[0]!), 'tampered-bytes', 'utf8');
      const tampered = verifyReleaseChecksums(dir, checksumsText);
      assert.equal(tampered.ok, false);
      assert.equal(tampered.failures[0]?.reason, 'DIGEST_MISMATCH');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('rejects traversal, symlinks, malformed manifests, duplicates, and missing files (FM-008, FM-031)', () => {
    const dir = makeTmpDir();
    try {
      const real = join(dir, 'real.txt');
      writeFileSync(real, 'ok', 'utf8');
      symlinkSync(real, join(dir, 'link.txt'));
      assert.throws(() => computeFileSha256Safe(dir, 'link.txt'));
      assert.throws(() => computeFileSha256Safe(dir, '../escape.txt'));
      assert.throws(() => computeFileSha256Safe(dir, '/etc/passwd'));

      const realEntry = computeFileSha256Safe(dir, 'real.txt');
      const emptyRes = verifyReleaseChecksums(dir, '   \n');
      assert.equal(emptyRes.ok, false);
      assert.equal(emptyRes.failures[0]?.reason, 'MALFORMED_LINE');

      const hostileManifest = [
        'not-a-valid-line',
        `${realEntry.sha256}  ../escape.txt`,
        `${realEntry.sha256}  link.txt`,
        `${realEntry.sha256}  missing.txt`,
        `${realEntry.sha256}  real.txt`,
        `${realEntry.sha256}  real.txt`,
      ].join('\n');
      const res = verifyReleaseChecksums(dir, hostileManifest);
      assert.equal(res.ok, false);
      const reasons = new Set(res.failures.map((f) => f.reason));
      assert.ok(reasons.has('MALFORMED_LINE'));
      assert.ok(reasons.has('UNSAFE_PATH'));
      assert.ok(reasons.has('SYMLINK_REJECTED'));
      assert.ok(reasons.has('MISSING_FILE'));
      assert.ok(reasons.has('DUPLICATE_PATH'));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
