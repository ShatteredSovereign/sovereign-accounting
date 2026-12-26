import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import {
  getWorkpaperHistory,
  listOwnerTrash,
  listWorkpapers,
  restoreWorkpaperFile,
  softDeleteWorkpaperFile,
  writeWorkpaperFile,
} from '../../src/workpapers/index.ts';

const dirs: string[] = [];
function tempDir(prefix: string): string {
  const d = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(d);
  return d;
}

afterEach(() => {
  while (dirs.length > 0) {
    const d = dirs.pop();
    if (d) rmSync(d, { recursive: true, force: true });
  }
});

describe('src/workpapers single-file revisioning & owner-only recovery', () => {
  it('stores plain per-client workpapers, preserves immutable SHA-256 revisions, and isolates clients', () => {
    const dataDir = tempDir('sa-wp-');
    const v1 = writeWorkpaperFile({
      dataDir,
      clientUuid: 'client-1234',
      relativePath: '2026/depreciation.csv',
      content: 'asset,cost\nTruck,45000\n',
      actor: 'alice',
      note: 'Initial schedule',
      now: '2026-03-01T10:00:00.000Z',
    });
    assert.equal(v1.currentVersion, 1);
    assert.equal(v1.revisions.length, 1);

    const v2 = writeWorkpaperFile({
      dataDir,
      clientUuid: 'client-1234',
      relativePath: '2026/depreciation.csv',
      content: 'asset,cost\nTruck,48000\n',
      actor: 'bob',
      note: 'Staff edit',
      now: '2026-03-02T10:00:00.000Z',
    });
    assert.equal(v2.currentVersion, 2);
    assert.equal(v2.revisions.length, 2);
    assert.notEqual(v1.currentSha256, v2.currentSha256);

    // Other client stays untouched
    writeWorkpaperFile({
      dataDir,
      clientUuid: 'client-9999',
      relativePath: '2026/bank-rec.csv',
      content: 'ok\n',
      actor: 'alice',
    });

    const liveFile = join(dataDir, 'clients', 'client-1234', 'workpapers', '2026', 'depreciation.csv');
    assert.equal(readFileSync(liveFile, 'utf8'), 'asset,cost\nTruck,48000\n');

    // Side-by-side owner restore of v1 does not overwrite v2 live file
    const sbs = restoreWorkpaperFile({
      dataDir,
      clientUuid: 'client-1234',
      relativePath: '2026/depreciation.csv',
      actor: 'tyler',
      actorRole: 'owner',
      version: 1,
      mode: 'side-by-side',
    });
    assert.equal(sbs.restoredRelativePath, '2026/depreciation.restored-v1.csv');
    assert.equal(readFileSync(sbs.restoredAbsolutePath, 'utf8'), 'asset,cost\nTruck,45000\n');
    assert.equal(readFileSync(liveFile, 'utf8'), 'asset,cost\nTruck,48000\n');
    assert.equal(listWorkpapers(dataDir, 'client-9999').length, 1);
  });

  it('soft-deletes to owner-only Trash, blocks non-owner restore, and restores single file cleanly', () => {
    const dataDir = tempDir('sa-wp-trash-');
    writeWorkpaperFile({
      dataDir,
      clientUuid: 'client-1234',
      relativePath: 'tax/k1-summary.txt',
      content: 'Partner A: 60%\n',
      actor: 'owner',
    });

    const deleted = softDeleteWorkpaperFile({
      dataDir,
      clientUuid: 'client-1234',
      relativePath: 'tax/k1-summary.txt',
      actor: 'junior-staff',
      now: '2026-04-01T15:00:00.000Z',
    });
    assert.equal(deleted.deleted, true);
    assert.equal(deleted.deletedBy, 'junior-staff');
    assert.ok(deleted.trashFileName);

    const livePath = join(dataDir, 'clients', 'client-1234', 'workpapers', 'tax', 'k1-summary.txt');
    const trashPath = join(dataDir, 'clients', 'client-1234', 'trash', deleted.trashFileName);
    assert.equal(existsSync(livePath), false);
    assert.equal(existsSync(trashPath), true);

    const trash = listOwnerTrash(dataDir, 'client-1234');
    assert.equal(trash.length, 1);
    assert.equal(trash[0]?.deletedBy, 'junior-staff');

    // Non-owner roles MUST be denied restore
    for (const role of ['staff', 'preparer', 'manager', 'viewer'] as const) {
      assert.throws(
        () =>
          restoreWorkpaperFile({
            dataDir,
            clientUuid: 'client-1234',
            relativePath: 'tax/k1-summary.txt',
            actor: 'junior-staff',
            actorRole: role,
          }),
        /only an owner/,
      );
    }

    // Owner restores in place
    const restored = restoreWorkpaperFile({
      dataDir,
      clientUuid: 'client-1234',
      relativePath: 'tax/k1-summary.txt',
      actor: 'tyler',
      actorRole: 'owner',
      mode: 'in-place',
    });
    assert.equal(restored.restoredFromVersion, 1);
    assert.equal(restored.newVersion, 2);
    assert.equal(readFileSync(livePath, 'utf8'), 'Partner A: 60%\n');
    assert.equal(listOwnerTrash(dataDir, 'client-1234').length, 0);
    assert.equal(getWorkpaperHistory(dataDir, 'client-1234', 'tax/k1-summary.txt').revisions.length, 2);
  });

  it('rejects path traversal, symlinks, reserved names, oversized payloads, and corrupted blobs', () => {
    const dataDir = tempDir('sa-wp-adv-');

    const badPaths = [
      '../escape.txt',
      'a/../../escape.txt',
      '/etc/passwd',
      'C:\\Windows\\win.ini',
      'bad\x00name.txt',
      'CON.txt',
      '__proto__/evil.txt',
      '',
    ];
    for (const p of badPaths) {
      assert.throws(
        () => writeWorkpaperFile({ dataDir, clientUuid: 'c1', relativePath: p, content: 'x', actor: 'a' }),
        Error,
      );
    }

    assert.throws(
      () => writeWorkpaperFile({ dataDir, clientUuid: '../bad', relativePath: 'ok.txt', content: 'x', actor: 'a' }),
      /invalid clientUuid/,
    );
    assert.throws(
      () => writeWorkpaperFile({ dataDir, clientUuid: 'c1', relativePath: 'ok.txt', content: 'x', actor: '  ' }),
      /actor/,
    );
    assert.throws(
      () => writeWorkpaperFile({ dataDir, clientUuid: 'c1', relativePath: 'big.bin', content: '123456', actor: 'a', maxBytes: 4 }),
      /exceeds maximum/,
    );
    assert.throws(
      () => writeWorkpaperFile({ dataDir, clientUuid: 'c1', relativePath: 'big.bin', content: '1', actor: 'a', maxBytes: Number.NaN }),
      /finite positive/,
    );

    // Symlink escape inside workpapers directory
    writeWorkpaperFile({ dataDir, clientUuid: 'c1', relativePath: 'seed.txt', content: 'seed', actor: 'a' });
    const outside = join(dataDir, 'outside.txt');
    writeFileSync(outside, 'secret');
    const symTarget = join(dataDir, 'clients', 'c1', 'workpapers', 'sym.txt');
    symlinkSync(outside, symTarget);
    assert.throws(
      () => writeWorkpaperFile({ dataDir, clientUuid: 'c1', relativePath: 'sym.txt', content: 'overwrite', actor: 'a' }),
      /symlink/,
    );

    // Corrupted history blob rejected on restore
    const rec = writeWorkpaperFile({ dataDir, clientUuid: 'c1', relativePath: 'ledger.csv', content: 'v1', actor: 'a' });
    const blobPath = join(dataDir, 'clients', 'c1', 'history', `${rec.currentSha256}.blob`);
    writeFileSync(blobPath, 'TAMPERED');
    assert.throws(
      () => restoreWorkpaperFile({ dataDir, clientUuid: 'c1', relativePath: 'ledger.csv', actor: 'owner', actorRole: 'owner' }),
      /SHA-256 mismatch/,
    );

    // Not found checks
    assert.throws(() => getWorkpaperHistory(dataDir, 'c1', 'missing.csv'), /not found/);
    assert.throws(() => softDeleteWorkpaperFile({ dataDir, clientUuid: 'c1', relativePath: 'missing.csv', actor: 'a' }), /not found/);
  });
});
