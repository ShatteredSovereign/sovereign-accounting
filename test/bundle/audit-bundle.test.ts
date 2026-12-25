import assert from 'node:assert/strict';
import {
  chmodSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { createAuditBundle, verifyAuditBundle } from '../../src/bundle/index.ts';
import { main, type Io } from '../../src/cli/main.ts';
import { Books } from '../../src/core/books.ts';
import { verifyTaxHandoffIntegrity, type TaxHandoffContract } from '../../src/export/index.ts';
import { verifyProformaIntegrity, type ProformaPackage } from '../../src/firm/index.ts';
import { checkHtmlLinks } from '../../src/viewer/index.ts';
import { readXlsxSheets } from '../../src/xlsx/index.ts';

const dirs: string[] = [];
function makeTmp(): string {
  const d = mkdtempSync(join(tmpdir(), 'sa-bundle-p4-'));
  dirs.push(d);
  return d;
}

afterEach(() => {
  while (dirs.length > 0) {
    const d = dirs.pop();
    if (d !== undefined) rmSync(d, { recursive: true, force: true });
  }
});

function captureIo(): { io: Io; out: string[]; err: string[] } {
  const out: string[] = [];
  const err: string[] = [];
  return {
    out,
    err,
    io: {
      out: (s) => out.push(s),
      err: (s) => err.push(s),
      interactive: false,
      prompt: () => Promise.resolve(''),
    },
  };
}

function seedBooks(dir: string): { books: Books; booksPath: string } {
  const booksPath = join(dir, 'books.sqlite');
  const books = Books.create(booksPath, { name: 'Bundle Audit Co' });
  books.addActor({ handle: 'tyler', kind: 'human', displayName: 'Tyler Tolbert' });
  books.addAccount({ number: '1000', name: 'Checking', class: 'A' }, 'tyler');
  books.addAccount({ number: '4000', name: 'Service Revenue', class: 'R' }, 'tyler');
  books.addAccount({ number: '5100', name: 'Software', class: 'X' }, 'tyler');

  const srcPath = join(dir, 'bank-stmt.csv');
  writeFileSync(srcPath, 'date,desc,amount\n2026-06-01,Client Retainer,5000.00\n2026-06-02,Cloud,-300.00\n');
  const src = books.addSource({ path: srcPath }, 'tyler');

  const p1 = books.propose(
    {
      date: '2026-06-01',
      kind: 'book',
      memo: 'Client retainer',
      lines: [
        { account: '1000', amountCents: 500_000n },
        { account: '4000', amountCents: -500_000n },
      ],
      cites: [{ source: src.displayNo, line: 2, quote: '2026-06-01,Client Retainer,5000.00' }],
    },
    'tyler',
  );
  books.sign({ subject: `proposal:${p1.id}`, role: 'approver', statement: 'approved', contentHash: p1.contentHash }, 'tyler');
  books.post(p1.id, 'tyler');

  books.propose(
    {
      date: '2026-06-02',
      kind: 'book',
      memo: 'Cloud bill',
      lines: [
        { account: '5100', amountCents: 30_000n },
        { account: '1000', amountCents: -30_000n },
      ],
      cites: [{ source: src.displayNo, line: 3, quote: '2026-06-02,Cloud,-300.00' }],
    },
    'tyler',
  );
  return { books, booksPath };
}

describe('P4 Accountant Audit Bundle (sa bundle / sa verify-bundle)', () => {
  it('builds a complete offline-browsable bundle with verified HTML, XLSX, exports, contracts, sources, and signoffs', () => {
    const dir = makeTmp();
    const { books } = seedBooks(dir);
    const bundleDir = join(dir, 'audit-bundle');
    try {
      const manifest = createAuditBundle(books, bundleDir, {
        taxYear: 2026,
        tier: 'firm',
        generatedAt: '2026-12-25T20:00:00Z',
      });
      assert.equal(manifest.booksName, 'Bundle Audit Co');
      assert.equal(manifest.booksVerified, true);
      assert.equal(manifest.files.length >= 20, true);

      const check = verifyAuditBundle(bundleDir);
      assert.equal(check.ok, true);
      assert.equal(check.verifiedFiles, manifest.files.length);
      assert.equal(check.problems.length, 0);

      // Offline viewer satisfies ADR 0010 zero-broken-link invariant
      const html = readFileSync(join(bundleDir, 'viewer/index.html'), 'utf8');
      assert.equal(checkHtmlLinks(html).ok, true);

      // Embedded OOXML .xlsx workbook is valid and carries _sa_meta
      const xlsx = readXlsxSheets(new Uint8Array(readFileSync(join(bundleDir, 'workbook/books.xlsx'))));
      assert.equal(xlsx.meta.booksName, 'Bundle Audit Co');

      // Tax-handoff and Proforma contracts verify cryptographically
      const handoff = JSON.parse(readFileSync(join(bundleDir, 'contracts/tax-handoff.v1.json'), 'utf8')) as TaxHandoffContract;
      assert.equal(verifyTaxHandoffIntegrity(handoff), true);
      const proforma = JSON.parse(readFileSync(join(bundleDir, 'contracts/proforma.v1.json'), 'utf8')) as ProformaPackage;
      assert.equal(verifyProformaIntegrity(proforma), true);

      // Sign-off certificates exported
      const signoffs = JSON.parse(readFileSync(join(bundleDir, 'signoffs/signoffs.json'), 'utf8')) as {
        certificates: readonly unknown[];
      };
      assert.equal(signoffs.certificates.length, 1);
    } finally {
      books.close();
    }
  });

  it('rejects tampered, missing, extra, symlinked files, and corrupt MANIFEST.json (FM-008, FM-011, FM-031)', () => {
    const dir = makeTmp();
    const { books } = seedBooks(dir);
    try {
      // 1. Tampered file
      const d1 = join(dir, 'b-tamper');
      createAuditBundle(books, d1, { taxYear: 2026 });
      writeFileSync(join(d1, 'README.txt'), 'TAMPERED');
      const r1 = verifyAuditBundle(d1);
      assert.equal(r1.ok, false);
      assert.equal(r1.problems.some((p) => p.includes('tampered')), true);

      // 2. Missing file
      const d2 = join(dir, 'b-missing');
      createAuditBundle(books, d2, { taxYear: 2026 });
      unlinkSync(join(d2, 'README.txt'));
      const r2 = verifyAuditBundle(d2);
      assert.equal(r2.ok, false);
      assert.equal(r2.problems.some((p) => p.includes('missing')), true);

      // 3. Unexpected extra file
      const d3 = join(dir, 'b-extra');
      createAuditBundle(books, d3, { taxYear: 2026 });
      writeFileSync(join(d3, 'rogue.txt'), 'extra');
      const r3 = verifyAuditBundle(d3);
      assert.equal(r3.ok, false);
      assert.equal(r3.problems.some((p) => p.includes('unexpected extra file')), true);

      // 4. Symlink injected into bundle and symlinked root
      const d4 = join(dir, 'b-symlink');
      createAuditBundle(books, d4, { taxYear: 2026 });
      symlinkSync(join(d4, 'README.txt'), join(d4, 'evil-link.txt'));
      const r4 = verifyAuditBundle(d4);
      assert.equal(r4.ok, false);
      assert.equal(r4.problems.some((p) => p.includes('symlink refused')), true);

      const linkRoot = join(dir, 'root-link');
      symlinkSync(d4, linkRoot);
      assert.equal(verifyAuditBundle(linkRoot).ok, false);

      // 5. Tampered MANIFEST.json self-hash and missing MANIFEST.json
      const d5 = join(dir, 'b-manifest');
      createAuditBundle(books, d5, { taxYear: 2026 });
      const mPath = join(d5, 'MANIFEST.json');
      const rawM = readFileSync(mPath, 'utf8');
      writeFileSync(mPath, rawM.replace('"Bundle Audit Co"', '"Evil Co"'));
      const r5 = verifyAuditBundle(d5);
      assert.equal(r5.ok, false);
      assert.equal(r5.problems.some((p) => p.includes('self-hash mismatch')), true);

      writeFileSync(mPath, '{not json');
      assert.equal(verifyAuditBundle(d5).ok, false);
      unlinkSync(mPath);
      assert.equal(verifyAuditBundle(d5).ok, false);

      // Clean up read-only source file mode before rmSync on Windows
      const srcFiles = createAuditBundle(books, join(dir, 'b-ro'), { taxYear: 2026 }).files.filter(
        (f) => f.category === 'source',
      );
      for (const sf of srcFiles) chmodSync(join(dir, 'b-ro', sf.path), 0o600);
    } finally {
      books.close();
    }
  });

  it('runs sa bundle and sa verify-bundle CLI end-to-end with non-zero exit on tamper', async () => {
    const dir = makeTmp();
    const { books, booksPath } = seedBooks(dir);
    books.close();

    const bundleDir = join(dir, 'cli-bundle');
    const c1 = captureIo();
    assert.equal(
      await main(['bundle', '--out', bundleDir, '--tax-year', '2026', '--kind', 'business', '--books', booksPath], c1.io),
      0,
    );
    assert.equal(c1.out.join('\n').includes('Created audit bundle'), true);

    const c2 = captureIo();
    assert.equal(await main(['verify-bundle', bundleDir], c2.io), 0);
    assert.equal(c2.out.join('\n').includes('OK: verified'), true);

    // Tamper and assert non-zero exit code 1
    writeFileSync(join(bundleDir, 'README.txt'), 'corrupted');
    const c3 = captureIo();
    assert.equal(await main(['verify-bundle', bundleDir], c3.io), 1);
    assert.equal(c3.out.join('\n').includes('FAILED:'), true);
  });

  it('exercises CLI error branches, --as-of, --json, and path containment (FM-008)', async () => {
    const dir = makeTmp();
    const { books, booksPath } = seedBooks(dir);
    books.close();

    const bundleDir = join(dir, 'cli-json-bundle');
    const c1 = captureIo();
    assert.equal(
      await main(
        ['bundle', '--out', bundleDir, '--as-of', '2026-12-31', '--json', '--books', booksPath],
        c1.io,
      ),
      0,
    );
    const parsedManifest = JSON.parse(c1.out.join('')) as { booksName: string };
    assert.equal(parsedManifest.booksName, 'Bundle Audit Co');

    const c2 = captureIo();
    assert.equal(await main(['verify-bundle', bundleDir, '--json'], c2.io), 0);
    assert.equal((JSON.parse(c2.out.join('')) as { ok: boolean }).ok, true);

    // Invalid CLI flags return exit code 2
    const cBadYear = captureIo();
    assert.equal(await main(['bundle', '--out', join(dir, 'x'), '--tax-year', '26', '--books', booksPath], cBadYear.io), 2);
    const cBadTier = captureIo();
    assert.equal(await main(['bundle', '--out', join(dir, 'x'), '--kind', 'bogus', '--books', booksPath], cBadTier.io), 2);
    const cMissingArg = captureIo();
    assert.equal(await main(['verify-bundle'], cMissingArg.io), 2);

    // Path traversal inside MANIFEST.json is rejected (FM-008)
    const mPath = join(bundleDir, 'MANIFEST.json');
    const badManifest = JSON.parse(readFileSync(mPath, 'utf8')) as { files: { path: string; sha256: string; bytes: number; category: string }[] };
    badManifest.files.push({ path: '../escape.txt', sha256: '0'.repeat(64), bytes: 1, category: 'readme' });
    writeFileSync(mPath, JSON.stringify(badManifest));
    assert.throws(() => verifyAuditBundle(bundleDir), /escapes root/);
  });

  it('enforces fs-safe symlink and traversal guards directly (FM-008, FM-031)', async () => {
    const { ensureSafeBundleRoot, readFileNoSymlink, resolveContainedPath, writeBundleFileAtomic } =
      await import('../../src/bundle/fs-safe.ts');
    const dir = makeTmp();
    const realRoot = ensureSafeBundleRoot(join(dir, 'root'));
    const linkDir = join(dir, 'link-dir');
    symlinkSync(realRoot, linkDir);
    assert.throws(() => ensureSafeBundleRoot(linkDir), /not a symlink/);

    assert.throws(() => resolveContainedPath(realRoot, '/abs/path'), /unsafe bundle relative path/);
    assert.throws(() => resolveContainedPath(realRoot, 'a\\b'), /unsafe bundle relative path/);

    const targetFile = join(realRoot, 'real.txt');
    writeFileSync(targetFile, 'ok');
    const linkFile = join(realRoot, 'link.txt');
    symlinkSync(targetFile, linkFile);
    assert.throws(() => readFileNoSymlink(linkFile), /symlink/);
    assert.throws(
      () => writeBundleFileAtomic(realRoot, 'link.txt', new Uint8Array([1])),
      /refusing to overwrite symbolic link/,
    );
  });
});
