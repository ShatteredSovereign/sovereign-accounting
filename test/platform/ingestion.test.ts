import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import {
  DEFAULT_INGESTION_LIMITS,
  addWorkpaperMount,
  assertValidLimits,
  classifyDocCategory,
  extractClientSlug,
  extractEntityType,
  extractTaxYear,
  loadStorageConfig,
  readIngestedIndex,
  removeWorkpaperMount,
  resolveUserDataDir,
  runWholeFolderIngestion,
  sortNewestYearsFirst,
} from '../../src/ingestion/index.ts';
import { writeZip } from '../../src/xlsx/zip.ts';

function makeTempDir(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

describe('User-Chosen Storage, Read-Only Workpaper Mounts & 20-Year Legacy Ingestion', () => {
  it('resolves user Data Folder and manages read-only Workpaper Mounts safely', () => {
    const dataDir = makeTempDir('sov-data-');
    const mountDir = makeTempDir('sov-mnt-');
    try {
      assert.equal(resolveUserDataDir(dataDir, '/unused'), resolveUserDataDir(undefined, dataDir));
      assert.equal(resolveUserDataDir(undefined, '/unused', dataDir), resolveUserDataDir(dataDir, '/unused'));

      const m1 = addWorkpaperMount(dataDir, { label: 'Seagate Archive', rootPath: mountDir });
      assert.equal(m1.readOnly, true);
      // Duplicate path returns existing mount idempotently
      assert.equal(addWorkpaperMount(dataDir, { label: 'Dup', rootPath: mountDir }).id, m1.id);
      assert.equal(loadStorageConfig(dataDir).workpaperMounts.length, 1);

      assert.equal(removeWorkpaperMount(dataDir, m1.id), true);
      assert.equal(removeWorkpaperMount(dataDir, 'nonexistent'), false);

      assert.throws(() => addWorkpaperMount(dataDir, { label: '', rootPath: mountDir }));
      assert.throws(() => addWorkpaperMount(dataDir, { label: 'Missing', rootPath: join(mountDir, 'nope') }));
    } finally {
      rmSync(dataDir, { recursive: true, force: true });
      rmSync(mountDir, { recursive: true, force: true });
    }
  });

  it('classifies years, entities, categories and validates finite positive limits (FM-029)', () => {
    assert.equal(extractTaxYear('Acme_LLC/2025/1120S_return.pdf'), 2025);
    assert.equal(extractTaxYear('misc/readme.txt'), null);
    assert.equal(extractClientSlug('Acme LLC/2024/bank_statement.csv'), 'acme-llc');
    assert.equal(extractClientSlug('2024/solo.pdf'), 'default-client');
    assert.equal(extractEntityType('2025/Form_1120S.pdf'), '1120S');
    assert.equal(extractEntityType('2025/Form_1065.pdf'), '1065');
    assert.equal(extractEntityType('2025/Form_1040.pdf'), '1040');
    assert.equal(classifyDocCategory('2025/941_payroll.pdf'), 'payroll');
    assert.equal(classifyDocCategory('2025/macrs_fixed_assets.xlsx'), 'fixed-assets');
    assert.equal(classifyDocCategory('2025/notes.txt'), 'other');

    const sorted = sortNewestYearsFirst([
      { taxYear: 2006, relPath: 'a' },
      { taxYear: null, relPath: 'z' },
      { taxYear: 2025, relPath: 'b' },
    ]);
    assert.deepEqual(sorted.map((x) => x.taxYear), [2025, 2006, null]);
    assert.throws(() => assertValidLimits({ ...DEFAULT_INGESTION_LIMITS, maxFiles: Number.NaN }));
    assert.throws(() => assertValidLimits({ ...DEFAULT_INGESTION_LIMITS, maxZipDepth: 0 }));
  });

  it('streams multi-year folders + nested ZIPs newest-first with SHA-256 dedup & resumable checkpoints', async () => {
    const dataDir = makeTempDir('sov-ing-data-');
    const srcDir = makeTempDir('sov-ing-src-');
    try {
      mkdirSync(join(srcDir, 'BayouCraft', '2025'), { recursive: true });
      mkdirSync(join(srcDir, 'BayouCraft', '2008'), { recursive: true });

      const sharedContent = 'Identical legacy trial balance payload for dedup verification';
      writeFileSync(join(srcDir, 'BayouCraft', '2025', 'trial_balance_2025.csv'), sharedContent, 'utf8');
      writeFileSync(join(srcDir, 'BayouCraft', '2008', 'trial_balance_2008.csv'), sharedContent, 'utf8');

      // Nested ZIP inside a 2024 archive
      const innerZip = writeZip([{ name: '2024/1120S_tax_return.txt', data: Buffer.from('2024 1120-S return data') }]);
      const outerZip = writeZip([
        { name: '2024/bank_statement.csv', data: Buffer.from('date,amount\n2024-01-02,500') },
        { name: '2024/nested_bundle.zip', data: innerZip },
      ]);
      writeFileSync(join(srcDir, 'BayouCraft', '2024_archive.zip'), outerZip);

      // Add a symlink that must be rejected & accounted for (FM-031)
      symlinkSync(join(srcDir, 'BayouCraft', '2025', 'trial_balance_2025.csv'), join(srcDir, 'BayouCraft', 'link.csv'));

      const firstRun = await runWholeFolderIngestion({ dataDir, sourceDir: srcDir });
      assert.equal(firstRun.archivesExtracted, 1);
      assert.equal(firstRun.newlyIngested, 4); // 2 regular files + 2 zip leaves
      assert.equal(firstRun.deduplicatedBlobs, 1); // 2008 file matches 2025 SHA-256
      assert.deepEqual(firstRun.yearsFound, [2025, 2024, 2008]);
      assert.ok(firstRun.errors.some((e) => e.code === 'SYMLINK_SKIPPED'));
      assert.equal(firstRun.truncated, false);

      const indexed = readIngestedIndex(dataDir);
      assert.equal(indexed.length, 4);
      // Newest year (2025) was processed first!
      assert.equal(indexed[0]?.taxYear, 2025);

      // Second run must resume cleanly via checkpoints with zero duplicate indexing
      const secondRun = await runWholeFolderIngestion({ dataDir, sourceDir: srcDir });
      assert.equal(secondRun.newlyIngested, 0);
      assert.equal(secondRun.skippedCheckpoint, 3);
      assert.equal(readIngestedIndex(dataDir).length, 4);

      // Zip depth cap test (maxZipDepth: 1 rejects nested zip)
      const dataDir2 = makeTempDir('sov-ing-depth-');
      try {
        const depthRun = await runWholeFolderIngestion({
          dataDir: dataDir2,
          sourceDir: srcDir,
          limits: { maxZipDepth: 1, maxFiles: 2 },
        });
        assert.equal(depthRun.truncated, true);
        const oversizedRun = await runWholeFolderIngestion({ dataDir: dataDir2, sourceDir: srcDir, limits: { maxFileBytes: 5 } });
        assert.ok(oversizedRun.errors.some((e) => e.code === 'FILE_TOO_LARGE'));
        await assert.rejects(() => runWholeFolderIngestion({ dataDir: dataDir2, sourceDir: join(srcDir, 'does-not-exist') }));
      } finally {
        rmSync(dataDir2, { recursive: true, force: true });
      }
    } finally {
      rmSync(dataDir, { recursive: true, force: true });
      rmSync(srcDir, { recursive: true, force: true });
    }
  });
});
