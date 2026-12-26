import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import {
  assertWithinDir,
  readRegularFileSync,
  createAtomicSnapshot,
  ensureDataLayout,
  escapeSqlPathLiteral,
  listSnapshots,
  loadSnapshotManifest,
  restoreSnapshot,
  verifySnapshot,
  writeAtomicFile,
} from '../../src/backup/index.ts';
import { Books } from '../../src/core/index.ts';

const dirs: string[] = [];
function tempDir(prefix: string): string {
  const d = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(d);
  return d;
}

function createSampleBooks(root: string): string {
  const booksPath = join(root, 'books.sqlite');
  const books = Books.create(booksPath, { name: 'Pelican Marine LLC' });
  try {
    books.addActor({ handle: 'owner', kind: 'human', displayName: 'Tyler' }, 'system');
    books.addAccount({ number: '1000', name: 'Cash', class: 'A' }, 'owner');
    books.addAccount({ number: '3000', name: 'Equity', class: 'E' }, 'owner');
    books.addAccount({ number: '4000', name: 'Revenue', class: 'R' }, 'owner');
  } finally {
    books.close();
  }
  return booksPath;
}

afterEach(() => {
  while (dirs.length > 0) {
    const d = dirs.pop();
    if (d) rmSync(d, { recursive: true, force: true });
  }
});

describe('src/backup atomic snapshots & drop-in hardware recovery', () => {
  it('creates plain data layout with zero DPAPI or registry state and verified VACUUM INTO snapshot', () => {
    const root = tempDir('sa-snap-');
    const booksPath = createSampleBooks(root);
    const dataDir = join(root, 'firm-data');

    const layout0 = ensureDataLayout(dataDir);
    assert.equal(layout0.zeroDpapi, true);
    assert.equal(layout0.zeroRegistryState, true);
    assert.equal(layout0.snapshotCount, 0);
    assert.equal(layout0.latestSnapshot, null);
    assert.equal(loadSnapshotManifest(dataDir), null);

    const rec = createAtomicSnapshot({
      dataDir,
      booksPath,
      trigger: 'nightly',
      now: '2026-12-25T02:00:00.000Z',
    });
    assert.equal(rec.trigger, 'nightly');
    assert.equal(rec.booksName, 'Pelican Marine LLC');
    assert.ok(rec.bytes > 0);
    assert.match(rec.sha256, /^[0-9a-f]{64}$/);

    const listed = listSnapshots(dataDir);
    assert.equal(listed.length, 1);
    assert.equal(listed[0]?.id, rec.id);

    const check = verifySnapshot(dataDir, rec.id);
    assert.equal(check.ok, true);
    assert.equal(check.ledgerValid, true);
    assert.equal(check.problems.length, 0);

    // Drop-in hardware recovery into a brand-new folder
    const targetDir = join(root, 'recovered-pc');
    const restored = restoreSnapshot({ dataDir, snapshotId: rec.id, targetDir });
    assert.equal(restored.verified, true);
    assert.equal(restored.sha256, rec.sha256);

    const reopened = Books.open(restored.restoredBooksPath);
    try {
      assert.equal(reopened.verify().ok, true);
      assert.equal(reopened.status().name, 'Pelican Marine LLC');
    } finally {
      reopened.close();
    }

    // Rejects overwrite unless explicitly requested
    assert.throws(() => restoreSnapshot({ dataDir, snapshotId: rec.id, targetDir }), /already exist/);
    const overwritten = restoreSnapshot({ dataDir, snapshotId: rec.id, targetDir, overwrite: true });
    assert.equal(overwritten.verified, true);
  });

  it('prunes snapshots beyond bounded retentionLimit', () => {
    const root = tempDir('sa-snap-prune-');
    const booksPath = createSampleBooks(root);
    const dataDir = join(root, 'data');

    const s1 = createAtomicSnapshot({ dataDir, booksPath, retentionLimit: 2, now: '2026-12-20T01:00:00.000Z' });
    const s2 = createAtomicSnapshot({ dataDir, booksPath, retentionLimit: 2, now: '2026-12-21T01:00:00.000Z' });
    const s3 = createAtomicSnapshot({ dataDir, booksPath, retentionLimit: 2, now: '2026-12-22T01:00:00.000Z' });

    const kept = listSnapshots(dataDir);
    assert.equal(kept.length, 2);
    assert.deepEqual(kept.map((s) => s.id), [s2.id, s3.id]);
    assert.equal(verifySnapshot(dataDir, s1.id).ok, false);
  });

  it('rejects corrupted snapshot bytes, tampered manifest, missing files, and invalid inputs fail-closed', () => {
    const root = tempDir('sa-snap-adv-');
    const booksPath = createSampleBooks(root);
    const dataDir = join(root, 'data');

    assert.throws(() => createAtomicSnapshot({ dataDir, booksPath, retentionLimit: 0 }), /retentionLimit/);
    assert.throws(() => createAtomicSnapshot({ dataDir, booksPath, retentionLimit: Number.NaN }), /retentionLimit/);
    assert.throws(
      () => createAtomicSnapshot({ dataDir, booksPath, trigger: 'bogus' as 'manual' }),
      /invalid snapshot trigger/,
    );

    const rec = createAtomicSnapshot({ dataDir, booksPath, trigger: 'app-close' });
    const snapFile = join(dataDir, 'snapshots', rec.fileName);

    // Corrupt snapshot bytes -> verifySnapshot and restoreSnapshot MUST reject
    const orig = readFileSync(snapFile);
    const corrupted = Buffer.from(orig);
    corrupted[corrupted.length - 1] = (corrupted[corrupted.length - 1] ?? 0) ^ 0xff;
    writeFileSync(snapFile, corrupted);

    const badCheck = verifySnapshot(dataDir, rec.id);
    assert.equal(badCheck.ok, false);
    assert.ok(badCheck.problems.some((p) => p.includes('SHA-256 mismatch')));
    assert.throws(
      () => restoreSnapshot({ dataDir, snapshotId: rec.id, targetDir: join(root, 'out') }),
      /refusing to restore invalid snapshot/,
    );

    // Missing snapshot file
    unlinkSync(snapFile);
    const missingCheck = verifySnapshot(dataDir, rec.id);
    assert.equal(missingCheck.ok, false);
    assert.ok(missingCheck.problems.some((p) => p.includes('missing')));

    // Unknown snapshot ID
    const unknownCheck = verifySnapshot(dataDir, 'does-not-exist');
    assert.equal(unknownCheck.ok, false);

    // Tampered manifest.json SHA-256
    const manifestPath = join(dataDir, 'snapshots', 'manifest.json');
    const parsed = JSON.parse(readFileSync(manifestPath, 'utf8')) as { retentionLimit: number };
    parsed.retentionLimit = 999;
    writeFileSync(manifestPath, JSON.stringify(parsed));
    assert.throws(() => loadSnapshotManifest(dataDir), /SHA-256 mismatch/);
    const tamperedVerify = verifySnapshot(dataDir, rec.id);
    assert.equal(tamperedVerify.ok, false);
  });

  it('enforces symlink, containment, and SQL path literal safety guards', () => {
    const root = tempDir('sa-snap-sec-');
    const outside = join(root, 'outside.txt');
    writeFileSync(outside, 'secret');
    const inner = join(root, 'inner');
    ensureDataLayout(inner);
    const linkPath = join(inner, 'snapshots', 'evil.link');
    symlinkSync(outside, linkPath);

    assert.throws(() => assertWithinDir(join(inner, 'snapshots'), linkPath), /symlink/);
    assert.throws(() => assertWithinDir(join(inner, 'snapshots'), outside), /escapes/);
    assert.throws(() => writeAtomicFile(linkPath, 'x'), /symlink/);
    assert.throws(() => escapeSqlPathLiteral('bad\x00path'), /control characters/);
    assert.equal(escapeSqlPathLiteral("o'brien.db"), "'o''brien.db'");
    assert.ok(assertWithinDir(join(inner, 'snapshots'), join(inner, 'snapshots', 'future.snapshot')).endsWith('future.snapshot'));
    assert.throws(() => assertWithinDir(join(inner, 'snapshots'), join(root, 'nonexistent-outside.snapshot')), /escapes/);
    assert.throws(() => readRegularFileSync(linkPath), /symlink/);
    assert.throws(() => readRegularFileSync(join(inner, 'snapshots')), /non-regular/);
  });
});
