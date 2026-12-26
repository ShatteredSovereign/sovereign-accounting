import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import {
  BINDER_MANIFEST_SCHEMA,
  exportEngagementBinder,
  isBinderPresetId,
  listBinderPresets,
  sanitizePeriodPrefix,
} from '../src/binder/index.ts';
import { Books } from '../src/core/index.ts';
import { sha256, toHex } from '../src/core/hash.ts';
import {
  appendSignOffRecord,
  createEmptySignOffLedger,
  generatePreparerKeyfile,
  saveSignOffLedger,
} from '../src/signing/index.ts';
import { parseSheetXml, readZip } from '../src/xlsx/index.ts';

function setupSampleBooks(dir: string): Books {
  const books = Books.create(join(dir, 'books.sqlite'), { name: 'Acme <Script> Co.' });
  books.addActor({ handle: 'alice', kind: 'human', displayName: 'Alice CPA' });
  books.addAccount({ number: '1000', name: 'Cash Checking', class: 'A' }, 'alice');
  books.addAccount({ number: '2000', name: 'Accounts Payable', class: 'L' }, 'alice');
  books.addAccount({ number: '3000', name: 'Owner Equity', class: 'E' }, 'alice');
  books.addAccount({ number: '4000', name: '=CMD|Revenue', class: 'R' }, 'alice');
  books.addAccount({ number: '5000', name: 'Office Supplies', class: 'X' }, 'alice');
  const srcFile = join(dir, 'receipt.txt');
  writeFileSync(srcFile, 'invoice #1', 'utf8');
  const src = books.addSource({ path: srcFile }, 'alice');

  const p1 = books.propose(
    {
      date: '2026-12-10',
      memo: '=HYPERLINK("http://evil") Client invoice',
      cites: [{ source: src.displayNo }],
      lines: [
        { account: '1000', amountCents: 250_000n },
        { account: '4000', amountCents: -250_000n },
      ],
    },
    'alice',
  );
  const s1 = books.subject(`proposal:${p1.id}`);
  books.sign({ subject: s1.ref, role: 'approver', statement: 'Approved', contentHash: s1.contentHash }, 'alice');
  books.post(p1.id, 'alice');

  const p2 = books.propose(
    {
      date: '2026-12-15',
      memo: 'Supplies purchase',
      cites: [{ source: src.displayNo }],
      lines: [
        { account: '5000', amountCents: 50_000n },
        { account: '1000', amountCents: -50_000n },
      ],
    },
    'alice',
  );
  const s2 = books.subject(`proposal:${p2.id}`);
  books.sign({ subject: s2.ref, role: 'approver', statement: 'Approved', contentHash: s2.contentHash }, 'alice');
  books.post(p2.id, 'alice');
  return books;
}

describe('Round 6: One-Click Engagement Binder Export', () => {
  it('exports 5-tab XLSX, print-ready HTML with Ed25519 stamps, neutralized CSVs, and SHA-256 manifest', () => {
    const dir = mkdtempSync(join(tmpdir(), 'sa-binder-r6-'));
    try {
      const books = setupSampleBooks(dir);
      try {
        // Create a real Ed25519 sign-off ledger
        const kf = generatePreparerKeyfile({
          preparerId: 'alice',
          preparerName: 'Alice CPA',
          passphrase: 'strong-passphrase-123',
          ptinOrLast4: '1234',
        });
        let ledger = createEmptySignOffLedger();
        const appended = appendSignOffRecord(ledger, {
          keyfile: kf.keyfile,
          passphrase: 'strong-passphrase-123',
          milestoneType: 'period_close',
          targetSha256: 'a'.repeat(64),
          clientUuid: 'client-acme',
          period: '2026-12',
          autoRegisterKey: true,
        });
        ledger = appended.ledger;
        const ledgerPath = join(dir, 'signing-ledger.json');
        saveSignOffLedger(ledgerPath, ledger);

        const outDir = join(dir, 'binder-out');
        const res = exportEngagementBinder({
          books,
          clientId: 'client-acme',
          clientName: 'Acme <Script> Co.',
          periodLabel: '2026-12',
          outDir,
          preset: 'year_end_review',
          basis: 'accrual',
          signOffLedgerPath: ledgerPath,
          exportedAt: '2026-12-26T06:00:00.000Z',
        });

        assert.equal(res.manifest.schemaVersion, BINDER_MANIFEST_SCHEMA);
        assert.equal(res.manifest.balanced, true);
        assert.equal(res.manifest.netIncomeCents, '200000');
        assert.equal(res.csvPaths.length, 4);
        assert.equal(res.manifest.files.length, 6);
        assert.ok(res.manifest.signOffStamps.some((s) => s.milestone === 'period_close' && s.signed));

        // Verify every SHA-256 hash in manifest matches actual file bytes on disk
        for (const f of res.manifest.files) {
          const full = join(outDir, f.relativePath);
          assert.ok(existsSync(full), `missing ${f.relativePath}`);
          const bytes = readFileSync(full);
          assert.equal(bytes.byteLength, f.bytes);
          assert.equal(toHex(sha256(bytes)), f.sha256);
        }

        // Verify 5-tab .xlsx workbook structure & real SUM formulas
        const zipEntries = readZip(readFileSync(res.workbookPath));
        assert.ok(zipEntries.has('xl/worksheets/sheet1.xml'));
        assert.ok(zipEntries.has('xl/worksheets/sheet5.xml'));
        const sheet1 = zipEntries.get('xl/worksheets/sheet1.xml');
        assert.ok(sheet1);
        const tieRows = parseSheetXml(new TextDecoder().decode(sheet1));
        assert.ok(tieRows.some((r) => r.some((c) => c.formula?.includes('SUM(Trial_Balance!D2:'))));

        // Verify print-ready HTML binder escaping & sign-off stamps
        const html = readFileSync(res.htmlBinderPath, 'utf8');
        assert.ok(html.includes('@media print'));
        assert.ok(html.includes('Table of Contents'));
        assert.ok(html.includes('VERIFIED'));
        assert.ok(!html.includes('<Script>'));
        assert.ok(html.includes('&lt;Script&gt;'));

        // Verify CSV formula injection neutralization (FM-016)
        const glCsv = readFileSync(join(outDir, '2026-12_General-Ledger.csv'), 'utf8');
        assert.ok(glCsv.includes("'=HYPERLINK"));
        assert.ok(glCsv.includes("'=CMD|Revenue"));

        // Custom group preset
        const customRes = exportEngagementBinder({
          books,
          clientId: 'client-acme',
          clientName: 'Acme Co.',
          periodLabel: '2026-Q4',
          outDir: join(dir, 'custom-out'),
          preset: 'custom_group',
          customGroupName: 'Partner Quarterly Pack',
        });
        assert.equal(customRes.manifest.presetLabel, 'Partner Quarterly Pack');
      } finally {
        books.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('validates presets and Windows-safe period labels', () => {
    assert.equal(listBinderPresets().length, 4);
    assert.equal(isBinderPresetId('monthly_close'), true);
    assert.equal(isBinderPresetId('bogus'), false);
    assert.equal(sanitizePeriodPrefix('2026-12'), '2026-12');
    assert.throws(() => sanitizePeriodPrefix('   '), /Invalid periodLabel/);
    assert.throws(() => sanitizePeriodPrefix('a'.repeat(40)), /Invalid periodLabel/);
  });
});
