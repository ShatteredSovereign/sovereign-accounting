import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { Books } from '../../src/core/index.ts';
import { evaluateRoundingVariance } from '../../src/core/rounding-variance.ts';
import { stageForensicAjeProposals } from '../../src/workpapers/forensic-aje.ts';
import { runForensicScan } from '../../src/workpapers/forensic-scan.ts';
import { resolveForensicOptions } from '../../src/workpapers/forensic-types.ts';
import { postVia, tempDir } from '../helpers.ts';

function addAcct(books: Books, number: string, name: string, cls: 'A' | 'L' | 'E' | 'R' | 'X'): void {
  books.addAccount({ number, name, class: cls }, 'alex');
}

function messyBooks(): { books: Books; src: string } {
  const dir = tempDir();
  const books = Books.create(join(dir, 'books.sqlite'), { name: 'Messy Client LLC (SYNTHETIC)' });
  books.addActor({ handle: 'alex', kind: 'human', displayName: 'Alex Test' });
  books.addActor({ handle: 'bot', kind: 'agent', displayName: 'Test agent' });
  addAcct(books, '1000', 'Business Checking', 'A');
  addAcct(books, '1100', 'Accounts Receivable', 'A');
  addAcct(books, '1500', 'Equipment', 'A');
  addAcct(books, '2000', 'Accounts Payable', 'L');
  addAcct(books, '2500', 'Equipment Loan Payable', 'L');
  addAcct(books, '3000', 'Retained Earnings', 'E');
  addAcct(books, '4000', 'Sales', 'R');
  addAcct(books, '6100', 'Rent', 'X');
  addAcct(books, '6300', 'Office Expense', 'X');
  addAcct(books, '6999', 'Uncategorized Suspense', 'X');
  addAcct(books, '6800', 'Loan Payment Expense', 'X');
  const file = join(dir, 'messy.csv');
  writeFileSync(file, 'synthetic messy client books\n');
  const src = books.addSource({ path: file }, 'alex').displayNo;
  const post = (date: string, memo: string, debit: string, credit: string, cents: bigint) => {
    postVia(books, {
      date,
      memo,
      lines: [{ account: debit, amountCents: cents }, { account: credit, amountCents: -cents }],
      cites: [{ source: src }],
    });
  };
  post('2025-01-01', 'Opening equity', '1000', '3000', 1_000_000n);
  post('2025-06-01', 'Prior year sales', '1000', '4000', 800_000n);
  post('2025-06-15', 'Prior year rent', '6100', '1000', 200_000n);
  post('2026-02-01', 'Current rent spike', '6100', '1000', 800_000n);
  post('2026-03-01', 'Laptop purchase', '6300', '1000', 450_000n);
  post('2026-03-15', 'Uncategorized vendor', '6999', '1000', 250_000n);
  post('2026-04-01', 'Office small 1', '6300', '1000', 5_000n);
  post('2026-04-02', 'Office small 2', '6300', '1000', 5_500n);
  post('2026-04-03', 'Office small 3', '6300', '1000', 4_800n);
  post('2026-04-04', 'Office outlier spike', '6300', '1000', 90_000n);
  post('2026-05-01', 'Overdraft cash', '6100', '1000', 2_000_000n);
  post('2026-06-01', 'Loan payment expense', '6800', '1000', 120_000n);
  post('2026-07-01', 'Sale of equipment proceeds', '1000', '4000', 300_000n);
  return { books, src };
}

describe('forensic GL cleanup engine', () => {
  it('detects RE break, negative cash, expensed capex, suspense, YoY spike, and stays deterministic', () => {
    const { books } = messyBooks();
    try {
      const first = runForensicScan(books, { taxYear: 2026 });
      const second = runForensicScan(books, { taxYear: 2026 });
      assert.deepEqual(first.findings.map((f) => f.id), second.findings.map((f) => f.id));
      const kinds = new Set(first.findings.map((f) => f.kind));
      assert.ok(kinds.has('re_break'));
      assert.ok(kinds.has('negative_cash'));
      assert.ok(kinds.has('expensed_capex'));
      assert.ok(kinds.has('suspense_balance'));
      assert.ok(kinds.has('yoy_variance'));
      assert.ok(kinds.has('txn_outlier'));
      assert.ok(kinds.has('misposted_loan'));
      assert.ok(kinds.has('misposted_disposal'));
      const capex = first.findings.find((f) => f.kind === 'expensed_capex');
      assert.equal(capex?.varianceCents, 450_000n);
      assert.ok(first.pbcQuestions.length >= 5);
      assert.ok(first.ajeProposals.every((p) => p.status === 'PROPOSED' && p.isAje));
      assert.equal(first.rounding[0]?.tag, 'TIED');
    } finally {
      books.close();
    }
  });

  it('stages PROPOSED AJEs without posting and covers rounding within vs above tolerance', () => {
    const { books } = messyBooks();
    try {
      const beforePosted = books.proposals('posted').length;
      const report = runForensicScan(books, { taxYear: 2026 }, [
        { label: '1099', expectedCents: 10_000n, actualCents: 10_050n },
        { label: 'K-1', expectedCents: 10_000n, actualCents: 10_250n },
      ]);
      const ids = stageForensicAjeProposals(books, report.ajeProposals, 'bot');
      assert.ok(ids.length >= 1);
      const again = stageForensicAjeProposals(books, report.ajeProposals, 'bot');
      assert.equal(again.length, 0);
      assert.equal(books.proposals('posted').length, beforePosted);
      assert.ok(books.proposals('open').some((p) => p.entry.memo.includes('is_aje:true')));
      assert.equal(report.rounding[1]?.tag, 'ROUNDING_VARIANCE');
      assert.equal(report.rounding[2]?.tag, 'CPA_EXCEPTION');
      const within = evaluateRoundingVariance({ expectedCents: 1n, actualCents: 2n, tier: 'external' });
      assert.equal(within.failsTieOut, false);
    } finally {
      books.close();
    }
  });

  it('rejects invalid scan years and non-positive thresholds', () => {
    assert.throws(() => resolveForensicOptions({ taxYear: 1800 }));
    assert.throws(() => resolveForensicOptions({ taxYear: 2026, yoyPctThreshold: 0n }));
    assert.throws(() => resolveForensicOptions({ taxYear: 2026, asOfDate: '2025-12-31' }), /taxYear/);
  });

  it('limits findings to the requested as-of date inside the tax year', () => {
    const { books } = messyBooks();
    try {
      const early = runForensicScan(books, { taxYear: 2026, fromDate: '2026-01-01', asOfDate: '2026-01-31' });
      assert.equal(early.findings.some((finding) => finding.kind === 'negative_cash'), false);
      assert.equal(early.findings.some((finding) => finding.kind === 'expensed_capex'), false);
      const full = runForensicScan(books, { taxYear: 2026 });
      assert.ok(full.findings.some((finding) => finding.kind === 'negative_cash'));
      assert.ok(full.findings.some((finding) => finding.kind === 'expensed_capex'));
    } finally {
      books.close();
    }
  });
});
