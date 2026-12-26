import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { Books } from '../src/core/books.ts';
import { main } from '../src/cli/main.ts';
import {
  GL_BATCH_CONTRACT,
  importGlBatch,
  parseGlBatchPayload,
} from '../src/modules/gl-batch-importer.ts';
import type { Io } from '../src/cli/context.ts';
import { startSaUiServer } from '../src/ui/server.ts';

function makeIo(out: string[], err: string[]): Io {
  return { out: (s) => { out.push(s); }, err: (s) => { err.push(s); }, interactive: false, prompt: () => Promise.resolve('') };
}

function makeTempDir(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

function makeBooks(dir: string): Books {
  const books = Books.create(join(dir, 'books.sqlite'), { name: 'Pelican Marine Repair LLC' });
  books.addActor({ handle: 'alice', kind: 'human', displayName: 'Alice CPA' }, 'system');
  return books;
}

const SAMPLE_PAYROLL_JOURNAL = {
  schemaVersion: 'sovereign.gl-journal.v1',
  idempotencyKey: 'gl-payrun:abc123def456789012345678',
  entryDate: '2025-03-31',
  memo: 'Payroll run PR-2025-03 (2025-03-16 to 2025-03-31)',
  lines: [
    { accountCode: '6100', accountName: 'Wages & Salaries Expense', debitCents: 1000000, creditCents: 0 },
    { accountCode: '6110', accountName: 'Employer Payroll Tax Expense', debitCents: 82500, creditCents: 0 },
    { accountCode: '1010', accountName: 'Operating Cash', debitCents: 0, creditCents: 745000 },
    { accountCode: '2110', accountName: 'Federal 941 Payroll Tax Payable', debitCents: 0, creditCents: 273000 },
    { accountCode: '2120', accountName: 'FUTA Payroll Tax Payable', debitCents: 0, creditCents: 6000 },
    { accountCode: '2130', accountName: 'State Income Tax Withholding Payable', debitCents: 0, creditCents: 42500 },
    { accountCode: '2140', accountName: 'State SUTA Unemployment Tax Payable', debitCents: 0, creditCents: 16000 },
  ],
  totalDebitsCents: 1082500,
  totalCreditsCents: 1082500,
};

const SAMPLE_FIXED_ASSETS_BATCH = {
  contract: 'sovereign.gl-batch.v1',
  sourceModule: 'sovereign.fixed-assets.v1',
  taxYear: 2025,
  book: 'gaap',
  entries: [
    {
      idempotencyKey: 'sfa-depr-0011223344556677',
      date: '2025-12-31',
      reference: 'SFA-DEPR-2025',
      memo: 'Annual gaap depreciation for 2025',
      lines: [
        { accountCode: '6500', accountName: 'Depreciation Expense', debitCents: '450000', creditCents: '0', memo: 'FY2025 gaap depreciation expense' },
        { accountCode: '1519', accountName: 'Accum. Depr. - Computer Equipment', debitCents: '0', creditCents: '150000', memo: 'FY2025 computers' },
        { accountCode: '1529', accountName: 'Accum. Depr. - Machinery & Equipment', debitCents: '0', creditCents: '300000', memo: 'FY2025 machinery' },
      ],
      totalDebitsCents: '450000',
      totalCreditsCents: '450000',
    },
  ],
  totalDebitsCents: '450000',
  totalCreditsCents: '450000',
  balanced: true,
};

describe('sovereign.gl-batch.v1 idempotent importer', () => {
  it('imports sovereign-payroll gl-journal.v1 and skips exact re-import idempotently', () => {
    const dir = makeTempDir('sa-glb-payroll-');
    const books = makeBooks(dir);
    try {
      const first = importGlBatch(books, JSON.stringify(SAMPLE_PAYROLL_JOURNAL), { actor: 'alice' });
      assert.equal(first.contract, GL_BATCH_CONTRACT);
      assert.equal(first.sourceModule, 'sovereign.payroll.v1');
      assert.equal(first.skipped, false);
      assert.deepEqual(first.postedEntryNumbers, [1]);
      assert.equal(first.totalDebitsCents, 1082500n);
      assert.equal(first.totalCreditsCents, 1082500n);
      assert.equal(first.accountDiagnostics.length, 7);
      assert.equal(books.trialBalance().balanced, true);

      const second = importGlBatch(books, SAMPLE_PAYROLL_JOURNAL, { actor: 'alice' });
      assert.equal(second.skipped, true);
      assert.deepEqual(second.postedEntryNumbers, []);
      assert.deepEqual(second.skippedEntryKeys, [SAMPLE_PAYROLL_JOURNAL.idempotencyKey]);
      assert.equal(books.status().entries, 1);
    } finally {
      books.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('imports sovereign-fixed-assets gl-batch.v1 (string & bigint cents) with contra-asset normal side', () => {
    const dir = makeTempDir('sa-glb-fa-');
    const books = makeBooks(dir);
    try {
      const res = importGlBatch(books, SAMPLE_FIXED_ASSETS_BATCH, { actor: 'alice' });
      assert.equal(res.skipped, false);
      assert.equal(res.sourceModule, 'sovereign.fixed-assets.v1');
      assert.deepEqual(res.postedEntryNumbers, [1]);
      const accum = books.accounts().find((a) => a.number === '1519');
      assert.ok(accum);
      assert.equal(accum.class, 'A');
      assert.equal(accum.normal, 'C');
      assert.equal(books.trialBalance().balanced, true);

      // Re-import with bigint values produces identical seal and skips cleanly
      const bigintBatch = {
        ...SAMPLE_FIXED_ASSETS_BATCH,
        totalDebitsCents: 450000n,
        totalCreditsCents: 450000n,
        entries: SAMPLE_FIXED_ASSETS_BATCH.entries.map((e) => ({
          ...e,
          totalDebitsCents: 450000n,
          totalCreditsCents: 450000n,
          lines: e.lines.map((l) => ({
            ...l,
            debitCents: BigInt(l.debitCents),
            creditCents: BigInt(l.creditCents),
          })),
        })),
      };
      const dup = importGlBatch(books, bigintBatch, { actor: 'alice' });
      assert.equal(dup.skipped, true);
      assert.equal(dup.sealSha256, res.sealSha256);
      assert.equal(books.status().entries, 1);
    } finally {
      books.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('handles partial-overlap batches, custom accountMap, and autoCreateAccounts=false', () => {
    const dir = makeTempDir('sa-glb-map-');
    const books = makeBooks(dir);
    try {
      books.addAccount({ number: '1000', name: 'Main Checking', class: 'A' }, 'alice');
      books.addAccount({ number: '4000', name: 'Service Revenue', class: 'R' }, 'alice');
      books.addAccount({ number: '3000', name: 'Owner Equity', class: 'E' }, 'alice');

      const batch1 = {
        contract: 'sovereign.gl-batch.v1',
        sourceModule: 'sovereign.time-billing.v1',
        entries: [
          {
            idempotencyKey: 'inv-1001',
            date: '2025-04-01',
            memo: 'Invoice 1001',
            lines: [
              { accountCode: '1010', accountName: 'Cash', debitCents: 25000, creditCents: 0 },
              { accountCode: '4000', accountName: 'Revenue', debitCents: 0, creditCents: 25000 },
            ],
          },
        ],
      };

      // Rejects when autoCreateAccounts=false and 1010 is unmapped
      assert.throws(
        () => importGlBatch(books, batch1, { actor: 'alice', autoCreateAccounts: false }),
        /does not exist in Books/,
      );

      // Succeeds when mapped via accountMap (Record)
      const r1 = importGlBatch(books, batch1, {
        actor: 'alice',
        accountMap: { '1010': '1000' },
        autoCreateAccounts: false,
      });
      assert.equal(r1.skipped, false);
      assert.equal(r1.accountDiagnostics.find((d) => d.accountCode === '1010')?.action, 'mapped');

      // Partial overlap: inv-1001 already imported, inv-1002 is new (using Map accountMap)
      const batch2 = {
        contract: 'sovereign.gl-batch.v1',
        sourceModule: 'sovereign.time-billing.v1',
        entries: [
          ...batch1.entries,
          {
            idempotencyKey: 'inv-1002',
            date: '2025-04-02',
            memo: 'Invoice 1002',
            lines: [
              { accountCode: '1010', accountName: 'Cash', debitCents: 35000, creditCents: 0 },
              { accountCode: '3000', accountName: 'Equity', debitCents: 0, creditCents: 35000 },
            ],
          },
        ],
      };
      const r2 = importGlBatch(books, batch2, {
        actor: 'alice',
        accountMap: new Map([['1010', '1000']]),
      });
      assert.equal(r2.skipped, false);
      assert.deepEqual(r2.skippedEntryKeys, ['inv-1001']);
      assert.deepEqual(r2.postedEntryNumbers, [2]);

      // All-entries-already-imported under a different sourceModule still skips cleanly
      const batch3 = { ...batch1, sourceModule: 'sovereign.other.v1' };
      const r3 = importGlBatch(books, batch3, { actor: 'alice', accountMap: { '1010': '1000' } });
      assert.equal(r3.skipped, true);
      assert.deepEqual(r3.postedEntryNumbers, []);
    } finally {
      books.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('rejects unbalanced, tampered, malformed, prototype-polluted, and invalid-date payloads', () => {
    assert.throws(() => parseGlBatchPayload('{bad json'), /Malformed GL batch JSON/);
    assert.throws(() => parseGlBatchPayload('[]'), /must be a JSON object/);
    assert.throws(() => parseGlBatchPayload({ contract: 'unknown.v1', entries: [] }), /Unsupported GL batch contract/);
    assert.throws(() => parseGlBatchPayload({ contract: 'sovereign.gl-batch.v1', balanced: false, entries: [] }), /balanced=false/);
    assert.throws(() => parseGlBatchPayload({ contract: 'sovereign.gl-batch.v1', entries: [] }), /non-empty array/);
    assert.throws(
      () => parseGlBatchPayload('{"contract":"sovereign.gl-batch.v1","__proto__":{"polluted":true},"entries":[]}'),
      /Forbidden key/,
    );
    assert.throws(
      () => parseGlBatchPayload({
        contract: 'sovereign.gl-batch.v1',
        entries: [{
          idempotencyKey: 'e1',
          date: '2025-02-30',
          memo: 'Bad date',
          lines: [
            { accountCode: '1010', debitCents: 100, creditCents: 0 },
            { accountCode: '4000', debitCents: 0, creditCents: 100 },
          ],
        }],
      }),
      /valid calendar date/,
    );
    assert.throws(
      () => parseGlBatchPayload({
        contract: 'sovereign.gl-batch.v1',
        entries: [{
          idempotencyKey: 'e2',
          date: '2025-03-01',
          memo: 'Unbalanced',
          lines: [
            { accountCode: '1010', debitCents: 100, creditCents: 0 },
            { accountCode: '4000', debitCents: 0, creditCents: 99 },
          ],
        }],
      }),
      /unbalanced/,
    );
    assert.throws(
      () => parseGlBatchPayload({
        contract: 'sovereign.gl-batch.v1',
        entries: [{
          idempotencyKey: 'e3',
          date: '2025-03-01',
          memo: 'Tampered total',
          lines: [
            { accountCode: '1010', debitCents: 100, creditCents: 0 },
            { accountCode: '4000', debitCents: 0, creditCents: 100 },
          ],
          totalDebitsCents: 999,
          totalCreditsCents: 100,
        }],
      }),
      /does not match line sum/,
    );
    assert.throws(
      () => parseGlBatchPayload({
        contract: 'sovereign.gl-batch.v1',
        entries: [{
          idempotencyKey: 'e4',
          date: '2025-03-01',
          memo: 'Negative cents',
          lines: [
            { accountCode: '1010', debitCents: -100, creditCents: 0 },
            { accountCode: '4000', debitCents: 0, creditCents: 100 },
          ],
        }],
      }),
      /non-negative/,
    );
    assert.throws(
      () => parseGlBatchPayload({
        contract: 'sovereign.gl-batch.v1',
        entries: [{
          idempotencyKey: 'e5',
          date: '2025-03-01',
          memo: 'Both sides positive',
          lines: [
            { accountCode: '1010', debitCents: 100, creditCents: 50 },
            { accountCode: '4000', debitCents: 0, creditCents: 50 },
          ],
        }],
      }),
      /cannot have both/,
    );
    assert.throws(
      () => parseGlBatchPayload({
        contract: 'sovereign.gl-batch.v1',
        entries: [{
          idempotencyKey: 'e6',
          date: '2025-03-01',
          memo: 'Zero line',
          lines: [
            { accountCode: '1010', debitCents: 0, creditCents: 0 },
            { accountCode: '4000', debitCents: 0, creditCents: 100 },
          ],
        }],
      }),
      /must have either/,
    );
  });

  it('wires CLI sa import-gl-batch cleanly including duplicate skip and symlink refusal', async () => {
    const dir = makeTempDir('sa-glb-cli-');
    const books = makeBooks(dir);
    books.close();
    const booksPath = join(dir, 'books.sqlite');
    const batchFile = join(dir, 'fa-batch.json');
    writeFileSync(batchFile, JSON.stringify(SAMPLE_FIXED_ASSETS_BATCH), 'utf8');
    const linkPath = join(dir, 'link.json');
    symlinkSync(batchFile, linkPath);

    try {
      const out1: string[] = [];
      const err1: string[] = [];
      const code1 = await main(
        ['import-gl-batch', batchFile, '--books', booksPath, '--as', 'alice'],
        makeIo(out1, err1),
      );
      assert.equal(code1, 0, err1.join('\n'));
      assert.match(out1.join('\n'), /Imported GL batch/);

      const out2: string[] = [];
      const code2 = await main(
        ['import-gl-batch', batchFile, '--books', booksPath, '--as', 'alice', '--json'],
        makeIo(out2, []),
      );
      assert.equal(code2, 0);
      const parsed2 = JSON.parse(out2.join('\n')) as { skipped: boolean };
      assert.equal(parsed2.skipped, true);

      const errLink: string[] = [];
      const codeLink = await main(
        ['import-gl-batch', linkPath, '--books', booksPath, '--as', 'alice'],
        makeIo([], errLink),
      );
      assert.equal(codeLink, 1);
      assert.match(errLink.join('\n'), /symlink/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('wires HTTP POST /api/modules/import-gl-batch with idempotency and validation', async () => {
    const dir = makeTempDir('sa-glb-http-');
    const books = makeBooks(dir);
    books.close();
    const srv = await startSaUiServer({ dir, dataDir: join(dir, 'data'), booksPath: join(dir, 'books.sqlite'), port: 0 });
    try {
      const res1 = await fetch(`${srv.url}/api/modules/import-gl-batch`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: srv.url, 'x-sovereign-csrf': srv.csrfToken },
        body: JSON.stringify({ payload: JSON.stringify(SAMPLE_PAYROLL_JOURNAL) }),
      });
      assert.equal(res1.status, 200);
      const body1 = (await res1.json()) as { ok: boolean; result: { skipped: boolean; postedEntryNumbers: number[] } };
      assert.equal(body1.ok, true);
      assert.equal(body1.result.skipped, false);
      assert.deepEqual(body1.result.postedEntryNumbers, [1]);

      const res2 = await fetch(`${srv.url}/api/modules/import-gl-batch`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: srv.url, 'x-sovereign-csrf': srv.csrfToken },
        body: JSON.stringify({ batch: SAMPLE_PAYROLL_JOURNAL }),
      });
      assert.equal(res2.status, 200);
      const body2 = (await res2.json()) as { ok: boolean; result: { skipped: boolean } };
      assert.equal(body2.result.skipped, true);

      const resBad = await fetch(`${srv.url}/api/modules/import-gl-batch`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: srv.url, 'x-sovereign-csrf': srv.csrfToken },
        body: JSON.stringify({ payload: '{broken' }),
      });
      assert.equal(resBad.status, 400);
    } finally {
      await srv.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
