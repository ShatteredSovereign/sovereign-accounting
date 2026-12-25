import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import {
  Books,
  buildBalanceSheet,
  buildBookToTaxBridge,
  buildIncomeStatement,
  buildSixColumnTrialBalance,
  DEFAULT_1099_THRESHOLD_CENTS,
  reconcileStatement,
  rollup1099Vendors,
  verifyCarryforwardParity,
  type TrialBalance,
} from '../src/core/index.ts';
import {
  buildTaxHandoffContract,
  exportTaxHandoffJson,
  TAX_HANDOFF_SCHEMA_VERSION,
  verifyTaxHandoffIntegrity,
} from '../src/export/index.ts';
import { applyCoaTemplate, getCoaTemplate, listCoaTemplates } from '../src/templates/index.ts';

function withBooks(fn: (books: Books, dir: string) => void): void {
  const dir = mkdtempSync(join(tmpdir(), 'sa-tiers-'));
  const books = Books.create(join(dir, 'books.sqlite'), { name: 'Three-Tier Synthetic Co' });
  try {
    fn(books, dir);
  } finally {
    books.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

describe('three-tier COA templates (personal -> business -> firm)', () => {
  it('lists all four templates and applies them idempotently with zero conversion loss', () => {
    const all = listCoaTemplates();
    assert.equal(all.length, 4);
    assert.deepEqual(
      all.map((t) => t.id),
      ['personal', 'sole-prop-schedule-c', 'llc-partnership', 's-corp'],
    );
    assert.throws(() => getCoaTemplate('constructor'), /unknown COA template/);
    assert.throws(() => getCoaTemplate('nonexistent'), /unknown COA template/);

    withBooks((books) => {
      books.addActor({ handle: 'owner', kind: 'human', displayName: 'Owner' });
      const first = applyCoaTemplate(books, 'personal', 'owner');
      assert.ok(first.added.length >= 15);
      assert.equal(first.skipped.length, 0);

      // Re-applying is idempotent
      const second = applyCoaTemplate(books, 'personal', 'owner');
      assert.equal(second.added.length, 0);
      assert.equal(second.skipped.length, first.added.length);

      // Graduating personal -> sole-prop-schedule-c adds new business accounts without losing existing ones
      const graduated = applyCoaTemplate(books, 'sole-prop-schedule-c', 'owner');
      assert.ok(graduated.added.includes('1100'));
      assert.ok(graduated.skipped.includes('1000'));
    });
  });
});

describe('financial statements, 6-column CPA TB, M-1/M-3 bridge, and 1099 rollup', () => {
  const sampleTb: TrialBalance = {
    asOf: '2026-12-31',
    rows: [
      { account: '1000', name: 'Checking', class: 'A', normal: 'D', balanceCents: 150_000n, debitCents: 150_000n, creditCents: 0n },
      { account: '2000', name: 'Accounts Payable', class: 'L', normal: 'C', balanceCents: -20_000n, debitCents: 0n, creditCents: 20_000n },
      { account: '3000', name: 'Owner Equity', class: 'E', normal: 'C', balanceCents: -50_000n, debitCents: 0n, creditCents: 50_000n },
      { account: '4000', name: 'Gross Receipts', class: 'R', normal: 'C', balanceCents: -120_000n, debitCents: 0n, creditCents: 120_000n },
      { account: '6300', name: 'Office Expense', class: 'X', normal: 'D', balanceCents: 40_000n, debitCents: 40_000n, creditCents: 0n },
    ],
    totalDebitCents: 190_000n,
    totalCreditCents: 190_000n,
    balanced: true,
  };

  it('produces exact-cent Income Statement and Balance Sheet with conservation tie-out', () => {
    const pnl = buildIncomeStatement(sampleTb);
    assert.equal(pnl.totalRevenueCents, 120_000n);
    assert.equal(pnl.totalExpenseCents, 40_000n);
    assert.equal(pnl.netIncomeCents, 80_000n);

    const bs = buildBalanceSheet(sampleTb);
    assert.equal(bs.totalAssetsCents, 150_000n);
    assert.equal(bs.totalLiabilitiesCents, 20_000n);
    assert.equal(bs.totalEquityCents, 50_000n);
    assert.equal(bs.currentNetIncomeCents, 80_000n);
    assert.equal(bs.totalLiabilitiesAndEquityCents, 150_000n);
    assert.equal(bs.balanced, true);
  });

  it('builds a balanced native 6-column CPA Trial Balance across AJE, RJE, and TJE layers', () => {
    const sixCol = buildSixColumnTrialBalance(sampleTb, [
      { account: '6300', layer: 'aje', amountCents: 5_000n },
      { account: '2000', layer: 'aje', amountCents: -5_000n },
      { account: '1000', layer: 'rje', amountCents: -1_000n },
      { account: '6300', layer: 'rje', amountCents: 1_000n },
      { account: '6300', layer: 'tje', amountCents: -2_000n },
      { account: '3000', layer: 'tje', amountCents: 2_000n },
    ]);
    assert.equal(sixCol.unadjustedBalanced, true);
    assert.equal(sixCol.adjustedBalanced, true);
    assert.equal(sixCol.taxBalanced, true);
    const office = sixCol.rows.find((r) => r.account === '6300');
    assert.equal(office?.unadjustedCents, 40_000n);
    assert.equal(office?.ajeCents, 5_000n);
    assert.equal(office?.rjeCents, 1_000n);
    assert.equal(office?.adjustedCents, 46_000n);
    assert.equal(office?.tjeCents, -2_000n);
    assert.equal(office?.taxCents, 44_000n);

    assert.throws(
      () => buildSixColumnTrialBalance(sampleTb, [{ account: '9999', layer: 'aje', amountCents: 100n }]),
      /unknown account/,
    );
  });

  it('computes Book-to-Tax M-1/M-3 bridge and 1099-NEC vendor rollup accurately', () => {
    const bridge = buildBookToTaxBridge(80_000n, [
      { code: 'M1-MEALS', description: '50% nondeductible meals', kind: 'permanent', amountCents: 3_500n },
      { code: 'M1-DEPR', description: 'MACRS accelerated depreciation', kind: 'temporary', amountCents: -10_000n },
    ]);
    assert.equal(bridge.totalPermanentCents, 3_500n);
    assert.equal(bridge.totalTemporaryCents, -10_000n);
    assert.equal(bridge.taxableIncomeCents, 73_500n);

    assert.equal(DEFAULT_1099_THRESHOLD_CENTS, 60_000n);
    const vendors = rollup109VendorsHelper();
    assert.equal(vendors.length, 2);
    assert.equal(vendors[0]?.vendorId, 'V-01');
    assert.equal(vendors[0]?.reportable1099, true);
    assert.equal(vendors[1]?.vendorId, 'V-02');
    assert.equal(vendors[1]?.reportable1099, false);

    assert.throws(() => rollup1099Vendors([], 0n), /positive/);
    assert.throws(
      () => rollup1099Vendors([{ vendorId: 'V-BAD', vendorName: 'Bad', amountCents: -100n, reportableCategory: true }]),
      /negative vendor payment/,
    );
  });
});

function rollup109VendorsHelper() {
  return rollup1099Vendors([
    { vendorId: 'V-02', vendorName: 'Small Contractor', amountCents: 45_000n, reportableCategory: true },
    { vendorId: 'V-01', vendorName: 'Design Studio LLC', amountCents: 35_000n, reportableCategory: true },
    { vendorId: 'V-01', vendorName: 'Design Studio LLC', amountCents: 30_000n, reportableCategory: true },
    { vendorId: 'V-03', vendorName: 'Software Corp', amountCents: 90_000n, reportableCategory: false },
  ]);
}

describe('bank/statement reconciliation and year-end carryforward parity gate', () => {
  it('reconciles cleared items, identifies outstanding checks/deposits, and flags discrepancies', () => {
    const ok = reconcileStatement({
      account: '1000',
      statementDate: '2026-01-31',
      openingBalanceCents: 100_000n,
      statementEndingCents: 115_000n,
      statementItems: [
        { id: 'S1', date: '2026-01-05', amountCents: 25_000n, description: 'Client ACH' },
        { id: 'S2', date: '2026-01-12', amountCents: -10_000n, description: 'Office Rent' },
      ],
      ledgerItems: [
        { entryRef: 'E-0001', date: '2026-01-05', amountCents: 25_000n, memo: 'Client ACH' },
        { entryRef: 'E-0002', date: '2026-01-12', amountCents: -10_000n, memo: 'Office Rent' },
        { entryRef: 'E-0003', date: '2026-01-30', amountCents: 5_000n, memo: 'Deposit in transit' },
        { entryRef: 'E-0004', date: '2026-01-31', amountCents: -2_000n, memo: 'Outstanding check' },
      ],
    });
    assert.equal(ok.reconciled, true);
    assert.equal(ok.differenceCents, 0n);
    assert.equal(ok.clearedLedgerEndingCents, 115_000n);
    assert.equal(ok.outstandingDepositsCents, 5_000n);
    assert.equal(ok.outstandingWithdrawalsCents, -2_000n);
    assert.equal(ok.bookEndingCents, 118_000n);
    assert.equal(ok.matched.length, 2);
    assert.equal(ok.unmatchedStatement.length, 0);
    assert.equal(ok.unclearedLedger.length, 2);

    const bad = reconcileStatement({
      account: '1000',
      statementDate: '2026-01-31',
      openingBalanceCents: 100_000n,
      statementEndingCents: 120_000n,
      statementItems: [{ id: 'S9', date: '2026-01-20', amountCents: 20_000n, description: 'Unrecorded wire' }],
      ledgerItems: [],
    });
    assert.equal(bad.reconciled, false);
    assert.equal(bad.differenceCents, 20_000n);
    assert.equal(bad.unmatchedStatement.length, 1);
  });

  it('passes carryforward parity when permanent balances and retained earnings tie to the cent, and fails on drift', () => {
    const pass = verifyCarryforwardParity({
      priorYear: 2025,
      nextYear: 2026,
      priorRetainedEarningsCents: 50_000n,
      priorNetIncomeCents: 80_000n,
      priorDistributionsCents: 20_000n,
      nextOpeningRetainedEarningsCents: 110_000n,
      priorPermanentBalances: [
        { account: '1000', class: 'A', balanceCents: 150_000n },
        { account: '2000', class: 'L', balanceCents: -40_000n },
        { account: '4000', class: 'R', balanceCents: -120_000n },
      ],
      nextOpeningBalances: [
        { account: '1000', class: 'A', balanceCents: 150_000n },
        { account: '2000', class: 'L', balanceCents: -40_000n },
      ],
    });
    assert.equal(pass.passed, true);
    assert.equal(pass.mismatches.length, 0);

    const failReport = verifyCarryforwardParity({
      priorYear: 2025,
      nextYear: 2026,
      priorRetainedEarningsCents: 50_000n,
      priorNetIncomeCents: 80_000n,
      priorDistributionsCents: 20_000n,
      nextOpeningRetainedEarningsCents: 109_999n,
      priorPermanentBalances: [{ account: '1000', class: 'A', balanceCents: 150_000n }],
      nextOpeningBalances: [{ account: '1000', class: 'A', balanceCents: 149_000n }],
    });
    assert.equal(failReport.passed, false);
    assert.equal(failReport.mismatches.length, 2);

    assert.throws(
      () => verifyCarryforwardParity({ ...pass, priorRetainedEarningsCents: 0n, priorNetIncomeCents: 0n, priorDistributionsCents: 0n, nextOpeningRetainedEarningsCents: 0n, priorPermanentBalances: [], nextOpeningBalances: [], priorYear: 2025, nextYear: 2027 }),
      /nextYear must equal priorYear \+ 1/,
    );
  });
});

describe('versioned TaxHandoffContract v1 export & integrity', () => {
  it('builds, hashes, exports, verifies, and detects tampering on TaxHandoffContract v1', () => {
    withBooks((books, dir) => {
      books.addActor({ handle: 'cpa', kind: 'human', displayName: 'Jane CPA' });
      applyCoaTemplate(books, 'sole-prop-schedule-c', 'cpa');
      const srcPath = join(dir, 'invoice.txt');
      writeFileSync(srcPath, 'Invoice #1001 Gross Receipts 1000.00\n');
      const src = books.addSource({ path: srcPath }, 'cpa');
      const prop = books.propose(
        {
          date: '2026-06-15',
          memo: 'Client invoice #1001',
          lines: [
            { account: '1000', amountCents: 100_000n },
            { account: '4000', amountCents: -100_000n },
          ],
          cites: [{ source: src.displayNo, line: 1, quote: 'Invoice #1001 Gross Receipts 1000.00' }],
        },
        'cpa',
      );
      const sub = books.subject(`proposal:${prop.id}`);
      books.sign({ subject: sub.ref, role: 'approver', statement: 'Approved', contentHash: sub.contentHash }, 'cpa');
      books.post(prop.id, 'cpa');

      const tb = books.trialBalance({ asOf: '2026-12-31' });
      const sixCol = buildSixColumnTrialBalance(tb, []);
      const pnl = buildIncomeStatement(tb);
      const bridge = buildBookToTaxBridge(pnl.netIncomeCents, []);
      const tpl = getCoaTemplate('sole-prop-schedule-c');
      const contract = buildTaxHandoffContract({
        tier: 'business',
        entity: { name: 'Synthetic Consulting LLC', entityType: 'sole-prop', accountingMethod: 'accrual' },
        taxYear: 2026,
        generatedAt: '2026-12-31T23:59:59Z',
        booksHeadHash: books.head().hash,
        sixColumnTrialBalance: sixCol,
        bookToTaxBridge: bridge,
        taxLineMappings: tpl.accounts.map((a) => ({ account: a.number, taxLine: a.taxLine })),
        vendor1099Summary: rollup109VendorsHelper(),
        sourceProvenance: books.sources().map((s) => ({
          source: s.displayNo,
          sha256: s.sha256,
          bytes: s.bytes,
          originalName: s.originalName,
          mediaType: s.mediaType,
        })),
      });

      assert.equal(contract.schemaVersion, TAX_HANDOFF_SCHEMA_VERSION);
      assert.equal(verifyTaxHandoffIntegrity(contract), true);
      assert.equal(verifyTaxHandoffIntegrity({ ...contract, taxYear: 2025 }), false);

      const exported = exportTaxHandoffJson({
        tier: 'business',
        entity: { name: 'Synthetic Consulting LLC', entityType: 'sole-prop', accountingMethod: 'accrual' },
        taxYear: 2026,
        generatedAt: '2026-12-31T23:59:59Z',
        booksHeadHash: books.head().hash,
        sixColumnTrialBalance: sixCol,
        bookToTaxBridge: bridge,
        taxLineMappings: [],
        vendor1099Summary: [],
        sourceProvenance: [],
      });
      assert.equal(exported.extension, '.json');
      assert.equal(exported.balanced, true);
      assert.equal(exported.mimeType, 'application/json');

      // Refuses unbalanced 6-column TB or failed carryforward parity
      assert.throws(
        () =>
          buildTaxHandoffContract({
            tier: 'business',
            entity: { name: 'Bad', accountingMethod: 'cash' },
            taxYear: 2026,
            generatedAt: '2026-12-31T23:59:59Z',
            booksHeadHash: books.head().hash,
            sixColumnTrialBalance: { ...sixCol, taxBalanced: false },
            bookToTaxBridge: bridge,
            taxLineMappings: [],
            vendor1099Summary: [],
            sourceProvenance: [],
          }),
        /not balanced/,
      );
      assert.throws(
        () =>
          buildTaxHandoffContract({
            tier: 'business',
            entity: { name: 'Bad', accountingMethod: 'cash' },
            taxYear: 2026,
            generatedAt: '2026-12-31T23:59:59Z',
            booksHeadHash: books.head().hash,
            sixColumnTrialBalance: sixCol,
            bookToTaxBridge: bridge,
            taxLineMappings: [],
            vendor1099Summary: [],
            carryforwardParity: {
              priorYear: 2025,
              nextYear: 2026,
              expectedRetainedEarningsCents: 100n,
              actualRetainedEarningsCents: 50n,
              mismatches: [{ account: 'RETAINED_EARNINGS', expectedCents: 100n, actualCents: 50n, differenceCents: -50n }],
              passed: false,
            },
            sourceProvenance: [],
          }),
        /carryforward parity gate failed/,
      );
    });
  });
});
