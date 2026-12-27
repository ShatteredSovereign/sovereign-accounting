/**
 * Unit, red-team, and end-to-end CLI tests for bookkeeping exports
 * (QuickBooks Desktop IIF, QuickBooks Online CSV, Xero CSV, Generic Balanced GL CSV)
 * and the versioned TaxSummaryJson handoff contract.
 */
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { main, type Io } from '../src/cli/main.ts';
import { Books } from '../src/core/books.ts';
import { SaError } from '../src/core/errors.ts';
import {
  assertSafeObjectKeys,
  buildTaxSummaryJson,
  escapeCsvCell,
  escapeIifField,
  exportBookkeeping,
  exportGenericCsvAje,
  exportGenericCsvCoa,
  exportGenericCsvTb,
  exportQbdIifAje,
  exportQbdIifCoa,
  exportQboCsvAje,
  exportQboCsvCoa,
  exportQboCsvTb,
  exportXeroCsvAje,
  exportXeroCsvCoa,
  extractBooksExportDataset,
  formatCentsDecimal,
  formatIifDate,
  neutralizeFormulaCell,
  TAX_SUMMARY_SCHEMA_VERSION,
  verifyTaxSummaryIntegrity,
  type ExportAccount,
  type ExportJournalEntry,
  type ExportTrialBalance,
  type TaxSummaryInput,
} from '../src/export/index.ts';

const SAMPLE_ACCOUNTS: readonly ExportAccount[] = [
  { number: '1000', name: 'Operating Cash', class: 'A', normal: 'D', description: 'Main checking', iifType: 'BANK' },
  { number: '1500', name: 'Accumulated Depreciation', class: 'A', normal: 'C', description: 'Equipment contra' },
  { number: '2000', name: 'Accrued Expenses', class: 'L', normal: 'C' },
  { number: '3000', name: 'Owner Equity', class: 'E', normal: 'C' },
  { number: '4000', name: 'Consulting Revenue', class: 'R', normal: 'C', taxCategory: '1120S.line1a_gross_receipts' },
  { number: '6100', name: 'Depreciation Expense', class: 'X', normal: 'D', taxCategory: '1120S.line14_depreciation' },
];

const SAMPLE_AJE: readonly ExportJournalEntry[] = [
  {
    entryNo: 'JE-0001',
    date: '2026-12-31',
    kind: 'adjusting',
    memo: 'Year-end depreciation accrual',
    lines: [
      {
        accountNumber: '6100',
        accountName: 'Depreciation Expense',
        debitCents: 125050n,
        creditCents: 0n,
        memo: 'Q4 equipment depreciation',
        entityName: 'Internal Adjustment',
        trackingName: 'Department',
        trackingOption: 'Operations',
      },
      {
        accountNumber: '1500',
        accountName: 'Accumulated Depreciation',
        debitCents: 0n,
        creditCents: 125050n,
        memo: 'Q4 equipment depreciation',
        entityName: 'Internal Adjustment',
      },
    ],
  },
];

const SAMPLE_TB: ExportTrialBalance = {
  asOf: '2026-12-31',
  rows: [
    { accountNumber: '1000', accountName: 'Operating Cash', class: 'A', normal: 'D', debitCents: 500000n, creditCents: 0n, balanceCents: 500000n },
    { accountNumber: '1500', accountName: 'Accumulated Depreciation', class: 'A', normal: 'C', debitCents: 0n, creditCents: 125050n, balanceCents: -125050n },
    { accountNumber: '4000', accountName: 'Consulting Revenue', class: 'R', normal: 'C', debitCents: 0n, creditCents: 500000n, balanceCents: -500000n, taxCategory: '1120S.line1a_gross_receipts' },
    { accountNumber: '6100', accountName: 'Depreciation Expense', class: 'X', normal: 'D', debitCents: 125050n, creditCents: 0n, balanceCents: 125050n, taxCategory: '1120S.line14_depreciation' },
  ],
  totalDebitCents: 625050n,
  totalCreditCents: 625050n,
  balanced: true,
};

function makeIo(): { io: Io; stdout: string[]; stderr: string[] } {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const io: Io = {
    out: (t) => stdout.push(t),
    err: (t) => stderr.push(t),
    interactive: false,
    prompt: () => Promise.resolve(''),
  };
  return { io, stdout, stderr };
}

describe('bookkeeping export formatters', () => {
  it('exports balanced QuickBooks Desktop .iif AJE and COA blocks', () => {
    const aje = exportQbdIifAje(SAMPLE_AJE);
    assert.equal(aje.format, 'qbd-iif');
    assert.equal(aje.type, 'aje');
    assert.equal(aje.extension, '.iif');
    assert.equal(aje.balanced, true);
    assert.equal(aje.totalDebitCents, 125050n);
    assert.equal(aje.totalCreditCents, 125050n);
    const lines = aje.content.trim().split('\n');
    assert.equal(lines[0], '!TRNS\tTRNSTYPE\tDATE\tACCNT\tNAME\tAMOUNT\tDOCNUM\tMEMO');
    assert.equal(lines[1], '!SPL\tTRNSTYPE\tDATE\tACCNT\tNAME\tAMOUNT\tDOCNUM\tMEMO');
    assert.equal(lines[2], '!ENDTRNS');
    assert.ok(lines[3]?.startsWith('TRNS\tGENERAL JOURNAL\t12/31/2026\tDepreciation Expense\tInternal Adjustment\t1250.50\tJE-0001\t'));
    assert.ok(lines[4]?.startsWith('SPL\tGENERAL JOURNAL\t12/31/2026\tAccumulated Depreciation\tInternal Adjustment\t-1250.50\tJE-0001\t'));
    assert.equal(lines[5], 'ENDTRNS');

    const coa = exportQbdIifCoa(SAMPLE_ACCOUNTS);
    assert.equal(coa.recordCount, SAMPLE_ACCOUNTS.length);
    assert.ok(coa.content.includes('ACCNT\tOperating Cash\tBANK\t1000\tMain checking'));
    assert.ok(coa.content.includes('ACCNT\tConsulting Revenue\tINC\t4000\t'));
  });

  it('exports QuickBooks Online CSV for AJE, COA, and Trial Balance', () => {
    const aje = exportQboCsvAje(SAMPLE_AJE);
    const ajeLines = aje.content.trim().split('\n');
    assert.equal(ajeLines[0], 'JournalNo,JournalDate,AccountName,Debits,Credits,Description,Name');
    assert.equal(ajeLines[1], 'JE-0001,2026-12-31,Depreciation Expense,1250.50,,Q4 equipment depreciation,Internal Adjustment');
    assert.equal(ajeLines[2], 'JE-0001,2026-12-31,Accumulated Depreciation,,1250.50,Q4 equipment depreciation,Internal Adjustment');

    const coa = exportQboCsvCoa(SAMPLE_ACCOUNTS);
    assert.equal(coa.content.trim().split('\n')[0], 'AccountNumber,AccountName,AccountType,DetailType,NormalSide');
    assert.ok(coa.content.includes('4000,Consulting Revenue,Income,Service/Fee Income,C'));

    const tb = exportQboCsvTb(SAMPLE_TB);
    assert.equal(tb.balanced, true);
    assert.equal(tb.content.trim().split('\n')[0], 'AccountNumber,AccountName,AccountClass,Debits,Credits,NetBalance');
    assert.ok(tb.content.includes('1500,Accumulated Depreciation,A,0.00,1250.50,-1250.50'));
  });

  it('exports Xero Manual Journals CSV and COA CSV with signed balanced amounts', () => {
    const aje = exportXeroCsvAje(SAMPLE_AJE);
    const lines = aje.content.trim().split('\n');
    assert.equal(lines[0], '*Narration,*Date,Description,*AccountCode,*TaxRate,*Amount,TrackingName1,TrackingOption1');
    assert.equal(lines[1], 'JE-0001: Year-end depreciation accrual,2026-12-31,Q4 equipment depreciation,6100,Tax Exempt (0%),1250.50,Department,Operations');
    assert.equal(lines[2], 'JE-0001: Year-end depreciation accrual,2026-12-31,Q4 equipment depreciation,1500,Tax Exempt (0%),-1250.50,,');

    const coa = exportXeroCsvCoa(SAMPLE_ACCOUNTS);
    assert.equal(coa.content.trim().split('\n')[0], '*Code,*Name,*Type,*Tax Code,Description');
    assert.ok(coa.content.includes('6100,Depreciation Expense,EXPENSE,Tax Exempt (0%),'));
  });

  it('exports Generic Balanced GL CSV for AJE, COA, and Trial Balance', () => {
    const aje = exportGenericCsvAje(SAMPLE_AJE);
    const lines = aje.content.trim().split('\n');
    assert.equal(lines[0], 'EntryNo,Date,Kind,AccountNumber,AccountName,Debit,Credit,SignedAmount,Memo,LineMemo');
    assert.ok(lines[1]?.includes('JE-0001,2026-12-31,adjusting,6100,Depreciation Expense,1250.50,0.00,1250.50'));
    assert.ok(lines[2]?.includes('JE-0001,2026-12-31,adjusting,1500,Accumulated Depreciation,0.00,1250.50,-1250.50'));

    const coa = exportGenericCsvCoa(SAMPLE_ACCOUNTS);
    assert.equal(coa.recordCount, SAMPLE_ACCOUNTS.length);
    const tb = exportGenericCsvTb(SAMPLE_TB);
    assert.equal(tb.totalDebitCents, 625050n);
    assert.equal(tb.totalCreditCents, 625050n);
  });

  it('builds and verifies deterministic TaxSummaryJson v1.0 contract', () => {
    const input: TaxSummaryInput = {
      entity: { name: 'Infinite Systems LLC', entityType: 'LLC-S', einLast4: '4321', accountingMethod: 'accrual' },
      taxYear: 2026,
      periodStart: '2026-01-01',
      periodEnd: '2026-12-31',
      trialBalance: SAMPLE_TB,
      adjustingEntries: SAMPLE_AJE,
      categoryMap: { '1000': 'balance_sheet.cash' },
    };
    const doc1 = buildTaxSummaryJson(input);
    const doc2 = buildTaxSummaryJson(input);
    assert.equal(doc1.schemaVersion, TAX_SUMMARY_SCHEMA_VERSION);
    assert.equal(doc1.balanced, true);
    assert.equal(doc1.totals.totalRevenueCents, '500000');
    assert.equal(doc1.totals.totalExpenseCents, '125050');
    assert.equal(doc1.totals.netIncomeCents, '374950');
    assert.equal(doc1.totals.netIncome, '3749.50');
    assert.equal(doc1.ajeSummary.count, 1);
    assert.equal(doc1.integrity.algorithm, 'sha256');
    assert.equal(doc1.integrity.canonicalization, 'rfc8785');
    assert.equal(doc1.integrity.sha256, doc2.integrity.sha256);
    assert.equal(verifyTaxSummaryIntegrity(doc1), true);

    const tampered = { ...doc1, totals: { ...doc1.totals, netIncome: '9999.99' } };
    assert.equal(verifyTaxSummaryIntegrity(tampered), false);
  });
});

describe('bookkeeping export security and red-team defenses', () => {
  it('neutralizes formula injection in text cells without corrupting negative numeric amounts', () => {
    for (const payload of ['=CMD()', '+SUM(A1:A2)', '-1+1', '@SUM(1,2)', '\t=1+1', '\r=1+1', '  =HYPERLINK("http://x")']) {
      const neutralized = neutralizeFormulaCell(payload);
      assert.ok(neutralized.startsWith("'"), `expected leading quote for ${JSON.stringify(payload)}`);
    }
    assert.equal(escapeCsvCell('-1250.50', true), '-1250.50');
    assert.equal(escapeIifField('-1250.50', true), '-1250.50');
    assert.equal(formatCentsDecimal(-125050n), '-1250.50');
    assert.equal(formatIifDate('2026-01-05'), '01/05/2026');

    const hostileEntry: ExportJournalEntry = {
      entryNo: 'JE-0002',
      date: '2026-12-31',
      kind: 'adjusting',
      memo: '=CMD("calc")\nSPL\tFAKE\t100.00',
      lines: [
        { accountNumber: '6100', accountName: '+Expense', debitCents: 1000n, creditCents: 0n, memo: '@evil\trow' },
        { accountNumber: '1000', accountName: 'Cash', debitCents: 0n, creditCents: 1000n, memo: '-dash memo' },
      ],
    };
    const iif = exportQbdIifAje([hostileEntry]);
    const iifLines = iif.content.trim().split('\n');
    // Exactly 3 header lines + 2 data lines + 1 ENDTRNS = 6 lines (no injected SPL row)
    assert.equal(iifLines.length, 6);
    assert.ok(iifLines[3]?.includes("'+Expense"));
    assert.ok(iifLines[3]?.includes("'@evil row"));
    assert.ok(iifLines[4]?.includes('-10.00'));
    assert.ok(iifLines[4]?.includes("'-dash memo"));

    const qbo = exportQboCsvAje([hostileEntry]);
    assert.ok(qbo.content.includes("'+Expense"));
    assert.ok(qbo.content.includes("'@evil"));
    assert.ok(qbo.content.includes("'-dash memo"));
  });

  it('rejects unbalanced journal entries, invalid tolerances, and unsupported format pairs', () => {
    const unbalanced: ExportJournalEntry = {
      entryNo: 'JE-BAD',
      date: '2026-12-31',
      kind: 'adjusting',
      memo: 'Off by 2 cents',
      lines: [
        { accountNumber: '6100', accountName: 'Expense', debitCents: 1002n, creditCents: 0n },
        { accountNumber: '1000', accountName: 'Cash', debitCents: 0n, creditCents: 1000n },
      ],
    };
    assert.throws(() => exportQbdIifAje([unbalanced]), (e: unknown) => e instanceof SaError && e.code === 'UNBALANCED');
    assert.throws(() => exportQboCsvAje([unbalanced]), (e: unknown) => e instanceof SaError && e.code === 'UNBALANCED');
    assert.throws(() => exportXeroCsvAje([unbalanced]), (e: unknown) => e instanceof SaError && e.code === 'UNBALANCED');
    assert.throws(() => exportGenericCsvAje([unbalanced]), (e: unknown) => e instanceof SaError && e.code === 'UNBALANCED');
    assert.throws(() => exportQbdIifAje([unbalanced], 2n), (e: unknown) => e instanceof SaError && e.code === 'INVALID_INPUT');
    const xeroTb = exportBookkeeping({ format: 'xero-csv', type: 'tb', dataset: { trialBalance: SAMPLE_TB } });
    assert.equal(xeroTb.type, 'tb');
    assert.equal(xeroTb.balanced, true);
    assert.match(xeroTb.content, /\*AccountCode/);
    const qbdTb = exportBookkeeping({ format: 'qbd-iif', type: 'tb', dataset: { trialBalance: SAMPLE_TB } });
    assert.equal(qbdTb.type, 'tb');
    assert.equal(qbdTb.balanced, true);
    assert.match(qbdTb.content, /!TRIALBAL/);
  });

  it('rejects prototype-pollution keys (__proto__, constructor, prototype)', () => {
    const pollutedProto = JSON.parse('{"__proto__":{"polluted":true}}') as unknown;
    const pollutedCtor = JSON.parse('{"constructor":{"polluted":true}}') as unknown;
    const pollutedPrototype = JSON.parse('{"nested":{"prototype":1}}') as unknown;
    assert.throws(() => assertSafeObjectKeys(pollutedProto), (e: unknown) => e instanceof SaError && e.code === 'INVALID_INPUT');
    assert.throws(() => assertSafeObjectKeys(pollutedCtor), (e: unknown) => e instanceof SaError && e.code === 'INVALID_INPUT');
    assert.throws(() => assertSafeObjectKeys(pollutedPrototype), (e: unknown) => e instanceof SaError && e.code === 'INVALID_INPUT');
  });
});

describe('end-to-end Books adapter and CLI export command', () => {
  it('extracts posted AJEs from Books and exports all formats via CLI', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'sa-export-'));
    try {
      const dbPath = join(dir, 'books.sqlite');
      const srcPath = join(dir, 'schedule.txt');
      writeFileSync(srcPath, 'Q4 depreciation schedule: 1250.50\n');
      const books = Books.create(dbPath, { name: 'Export Test Co.' });
      books.addActor({ handle: 'alice', kind: 'human', displayName: 'Alice CPA' });
      books.addAccount({ number: '1500', name: 'Accumulated Depreciation', class: 'A', normal: 'C' }, 'alice');
      books.addAccount({ number: '6100', name: 'Depreciation Expense', class: 'X', normal: 'D' }, 'alice');
      const doc = books.addSource({ path: srcPath, provenance: 'firm' }, 'alice');
      const prop = books.propose(
        {
          date: '2026-12-31',
          kind: 'adjusting',
          memo: 'Year-end depreciation',
          lines: [
            { account: '6100', amountCents: 125050n },
            { account: '1500', amountCents: -125050n },
          ],
          cites: [{ source: doc.displayNo, line: 1 }],
        },
        'alice',
      );
      books.sign(
        {
          subject: `proposal:${String(prop.id)}`,
          role: 'approver',
          statement: 'Approved AJE',
          contentHash: prop.contentHash,
        },
        'alice',
      );
      books.post(prop.id, 'alice');

      const dataset = extractBooksExportDataset(books, { kind: 'adjusting', taxYear: 2026 });
      assert.equal(dataset.entries?.length, 1);
      assert.equal(dataset.accounts?.length, 2);
      books.close();

      // CLI --json mode for qbd-iif AJE
      const r1 = makeIo();
      const code1 = await main(['export', '--books', dbPath, '--format', 'qbd-iif', '--type', 'aje', '--json'], r1.io);
      assert.equal(code1, 0);
      const parsed1 = JSON.parse(r1.stdout.join('')) as { format: string; balanced: boolean; recordCount: number; content: string };
      assert.equal(parsed1.format, 'qbd-iif');
      assert.equal(parsed1.balanced, true);
      assert.equal(parsed1.recordCount, 1);
      assert.ok(parsed1.content.includes('ENDTRNS'));

      // CLI --out FILE mode for tax-summary-json
      const outPath = join(dir, 'tax-summary.json');
      const r2 = makeIo();
      const code2 = await main(
        ['export', '--books', dbPath, '--format', 'tax-summary-json', '--type', 'tax-summary', '--tax-year', '2026', '--out', outPath],
        r2.io,
      );
      assert.equal(code2, 0);
      const written = JSON.parse(readFileSync(outPath, 'utf8')) as { schemaVersion: string; integrity: { sha256: string } };
      assert.equal(written.schemaVersion, '1.0');
      assert.equal(written.integrity.sha256.length, 64);

      // CLI usage error on bad format
      const r3 = makeIo();
      const code3 = await main(['export', '--books', dbPath, '--format', 'bogus', '--type', 'aje'], r3.io);
      assert.equal(code3, 2);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('excludes a 2019 entry from the 2026 tax summary while keeping 2026 activity', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'sa-tax-year-'));
    try {
      const dbPath = join(dir, 'books.sqlite');
      const srcPath = join(dir, 'support.txt');
      writeFileSync(srcPath, 'synthetic support for tax-year scoping\n');
      const books = Books.create(dbPath, { name: 'Tax Year Scope Co.' });
      books.addActor({ handle: 'alice', kind: 'human', displayName: 'Alice CPA' });
      books.addAccount({ number: '1000', name: 'Cash', class: 'A' }, 'alice');
      books.addAccount({ number: '6100', name: 'Office Expense', class: 'X' }, 'alice');
      const doc = books.addSource({ path: srcPath, provenance: 'firm' }, 'alice');
      const postExpense = (date: string, cents: bigint, memo: string): void => {
        const prop = books.propose(
          {
            date,
            memo,
            lines: [
              { account: '6100', amountCents: cents },
              { account: '1000', amountCents: -cents },
            ],
            cites: [{ source: doc.displayNo, line: 1 }],
          },
          'alice',
        );
        books.sign(
          {
            subject: `proposal:${String(prop.id)}`,
            role: 'approver',
            statement: 'Approved synthetic expense',
            contentHash: prop.contentHash,
          },
          'alice',
        );
        books.post(prop.id, 'alice');
      };
      postExpense('2026-03-15', 10_000n, 'TY 2026 office expense');
      postExpense('2019-06-15', 1_000n, 'TY 2019 leaked expense');

      const dataset = extractBooksExportDataset(books, { taxYear: 2026 });
      assert.equal(dataset.taxSummary?.taxYear, 2026);
      assert.equal(dataset.taxSummary?.periodStart, '2026-01-01');
      assert.equal(dataset.taxSummary?.periodEnd, '2026-12-31');
      const taxSummary = dataset.taxSummary;
      assert.ok(taxSummary);
      const summary = buildTaxSummaryJson(taxSummary);
      assert.equal(summary.totals.totalExpenseCents, '10000');
      assert.equal(summary.period.startDate, '2026-01-01');
      assert.equal(summary.period.endDate, '2026-12-31');
      books.close();

      const outPath = join(dir, 'tax-summary.json');
      const r = makeIo();
      const code = await main(
        ['export', '--books', dbPath, '--format', 'tax-summary-json', '--type', 'tax-summary', '--tax-year', '2026', '--out', outPath],
        r.io,
      );
      assert.equal(code, 0);
      const written = JSON.parse(readFileSync(outPath, 'utf8')) as { taxYear: number; totals: { totalExpenseCents: string } };
      assert.equal(written.taxYear, 2026);
      assert.equal(written.totals.totalExpenseCents, '10000');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
