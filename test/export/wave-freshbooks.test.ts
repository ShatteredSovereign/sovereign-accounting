import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  exportBookkeeping,
  exportFreshbooksCsvAje,
  exportFreshbooksCsvCoa,
  exportFreshbooksCsvTb,
  exportWaveCsvAje,
  exportWaveCsvCoa,
  exportWaveCsvTb,
  type ExportAccount,
  type ExportJournalEntry,
  type ExportTrialBalance,
} from '../../src/export/index.ts';

const ACCOUNTS: readonly ExportAccount[] = [
  { number: '1000', name: 'Checking', class: 'A', normal: 'D', description: 'Main bank' },
  { number: '2000', name: 'Accounts Payable', class: 'L', normal: 'C' },
  { number: '3000', name: 'Owner Equity', class: 'E', normal: 'C' },
  { number: '4000', name: 'Consulting Revenue', class: 'R', normal: 'C' },
  { number: '5000', name: '  =cmd|"/C calc"!A0', class: 'X', normal: 'D', description: '\t+1+1' },
];

const ENTRIES: readonly ExportJournalEntry[] = [
  {
    entryNo: 'JE-0001',
    date: '2026-03-15',
    kind: 'adjusting',
    memo: '  =SUM(A1:A2)',
    lines: [
      { accountNumber: '1000', accountName: 'Checking', debitCents: 15000n, creditCents: 0n, memo: 'Deposit' },
      { accountNumber: '4000', accountName: 'Consulting Revenue', debitCents: 0n, creditCents: 15000n },
    ],
  },
];

const TB: ExportTrialBalance = {
  asOf: '2026-12-31',
  rows: [
    { accountNumber: '1000', accountName: 'Checking', class: 'A', normal: 'D', debitCents: 15000n, creditCents: 0n, balanceCents: 15000n },
    { accountNumber: '4000', accountName: 'Consulting Revenue', class: 'R', normal: 'C', debitCents: 0n, creditCents: 15000n, balanceCents: -15000n },
  ],
  totalDebitCents: 15000n,
  totalCreditCents: 15000n,
  balanced: true,
};

describe('wave-csv and freshbooks-csv bookkeeping exports', () => {
  it('exports Wave AJE, COA, and TB with FM-016 formula neutralization', () => {
    const aje = exportWaveCsvAje(ENTRIES);
    assert.equal(aje.format, 'wave-csv');
    assert.equal(aje.balanced, true);
    assert.equal(aje.totalDebitCents, 15000n);
    assert.match(aje.content, /Date,Description,Account,Debit,Credit,Memo/);
    assert.match(aje.content, /150.00/);

    const coa = exportWaveCsvCoa(ACCOUNTS);
    assert.equal(coa.recordCount, 5);
    assert.match(coa.content, /' {2}=cmd/);
    assert.equal(coa.content.includes("'\t+1+1"), true);

    const tb = exportWaveCsvTb(TB);
    assert.equal(tb.balanced, true);
    assert.equal(tb.recordCount, 2);
  });

  it('exports FreshBooks AJE, COA, and TB with FM-016 formula neutralization', () => {
    const aje = exportFreshbooksCsvAje(ENTRIES);
    assert.equal(aje.format, 'freshbooks-csv');
    assert.equal(aje.balanced, true);
    assert.match(aje.content, /Entry Number,Account Number,Account Name/);
    assert.match(aje.content, /' {2}=SUM/);

    const coa = exportFreshbooksCsvCoa(ACCOUNTS);
    assert.equal(coa.recordCount, 5);
    assert.match(coa.content, /Debit/);
    assert.match(coa.content, /Credit/);

    const tb = exportFreshbooksCsvTb(TB);
    assert.equal(tb.balanced, true);
    assert.equal(tb.totalCreditCents, 15000n);
  });

  it('dispatches wave-csv and freshbooks-csv via exportBookkeeping and rejects unbalanced entries', () => {
    for (const format of ['wave-csv', 'freshbooks-csv'] as const) {
      assert.equal(exportBookkeeping({ format, type: 'aje', dataset: { entries: ENTRIES } }).balanced, true);
      assert.equal(exportBookkeeping({ format, type: 'coa', dataset: { accounts: ACCOUNTS } }).recordCount, 5);
      assert.equal(exportBookkeeping({ format, type: 'tb', dataset: { trialBalance: TB } }).balanced, true);
    }

    const unbalanced: ExportJournalEntry[] = [
      {
        entryNo: 'JE-BAD',
        date: '2026-03-15',
        kind: 'book',
        memo: 'bad',
        lines: [
          { accountNumber: '1000', accountName: 'Cash', debitCents: 500n, creditCents: 0n },
          { accountNumber: '4000', accountName: 'Rev', debitCents: 0n, creditCents: 100n },
        ],
      },
    ];
    assert.throws(() => exportWaveCsvAje(unbalanced), /unbalanced/i);
    assert.throws(() => exportFreshbooksCsvAje(unbalanced), /unbalanced/i);
  });
});
