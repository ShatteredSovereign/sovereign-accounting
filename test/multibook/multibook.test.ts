import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { Books } from '../../src/core/books.ts';
import { ClientKnowledgeGraph } from '../../src/kg/index.ts';
import {
  BUILT_IN_LENSES,
  MultiBookStore,
  computeLensComparison,
  createCustomLens,
  multiBookStorePath,
  parseStrictCents,
  projectLens,
  recordLensDecisionToKg,
  resolvePolicyLenses,
  simulateFpaScenario,
  simulateFpaScenarios,
} from '../../src/multibook/index.ts';

function makeFixtureBooks(): { dir: string; booksPath: string; books: Books } {
  const dir = mkdtempSync(join(tmpdir(), 'sa-mb-test-'));
  const booksPath = join(dir, 'books.sqlite');
  const books = Books.create(booksPath, { name: 'MultiBook Corp' });
  books.addActor({ handle: 'owner', kind: 'human', displayName: 'Owner' });
  books.addAccount({ number: '1000', name: 'Cash', class: 'A' }, 'owner');
  books.addAccount({ number: '1500', name: 'Equipment Fixed Asset', class: 'A' }, 'owner');
  books.addAccount({ number: '2000', name: 'Accounts Payable', class: 'L' }, 'owner');
  books.addAccount({ number: '3000', name: 'Owner Equity', class: 'E' }, 'owner');
  books.addAccount({ number: '4000', name: 'Service Revenue', class: 'R' }, 'owner');
  books.addAccount({ number: '5000', name: 'Operating Expense', class: 'X' }, 'owner');
  books.addAccount({ number: '5100', name: 'Depreciation Expense', class: 'X' }, 'owner');
  books.addAccount({ number: '5200', name: 'Meals & Entertainment', class: 'X' }, 'owner');

  const srcPath = join(dir, 'seed.txt');
  writeFileSync(srcPath, 'Seed ledger support', 'utf8');
  const src = books.addSource({ path: srcPath, provenance: 'client' }, 'owner');

  const post = (date: string, memo: string, lines: { account: string; amountCents: bigint }[]): void => {
    const p = books.propose({ date, memo, lines, cites: [{ source: src.displayNo }] }, 'owner');
    books.sign({ subject: `proposal:${p.id}`, role: 'approver', contentHash: p.contentHash, statement: 'ok' }, 'owner');
    books.post(p.id, 'owner');
  };

  post('2026-01-01', 'Owner capital', [
    { account: '1000', amountCents: 10_000_000n },
    { account: '3000', amountCents: -10_000_000n },
  ]);
  post('2026-02-01', 'Client revenue', [
    { account: '1000', amountCents: 8_000_000n },
    { account: '4000', amountCents: -8_000_000n },
  ]);
  post('2026-03-01', 'Operating & meals expense', [
    { account: '5000', amountCents: 2_000_000n },
    { account: '5200', amountCents: 400_000n },
    { account: '2000', amountCents: -2_400_000n },
  ]);
  post('2026-04-01', 'Equipment purchase', [
    { account: '1500', amountCents: 3_000_000n },
    { account: '1000', amountCents: -3_000_000n },
  ]);
  return { dir, booksPath, books };
}

describe('Multi-Book Policy Lenses (ADR 0011)', () => {
  it('projects Book, Tax, Bank-Covenant, and custom lenses non-destructively with exact M-1/M-3 bridge', () => {
    const { dir, booksPath, books } = makeFixtureBooks();
    try {
      const baseBefore = books.trialBalance();
      const custom = createCustomLens({ id: 'fpa_mgmt', name: 'Internal FP&A', version: '1.1.0' });
      const lenses = resolvePolicyLenses(['book', 'tax', 'bank_covenant', 'fpa_mgmt'], [custom]);
      assert.equal(lenses.length, 4);
      assert.equal(BUILT_IN_LENSES.has('book'), true);

      const store = MultiBookStore.open(booksPath);
      store.saveCustomLens({ id: 'fpa_mgmt', name: 'Internal FP&A' });
      // Permanent 50% meals disallowance (increases taxable income by $2,000 = 200_000n)
      const adj1 = store.addAdjustment({
        lensId: 'tax',
        kind: 'book_to_tax',
        debitAccount: '3000',
        creditAccount: '5200',
        amountCents: 200_000n,
        rationale: 'IRC Sec 274(n) 50% meals disallowance',
        effectiveDate: '2026-12-31',
        authorityRef: 'IRC-274n',
        reversible: false,
        taxDiffKind: 'permanent',
      });
      // Temporary Section 179 accelerated depreciation (decreases taxable income by $10,000 = 1_000_000n)
      const adj2 = store.addAdjustment({
        lensId: 'tax',
        kind: 'depreciation',
        debitAccount: '5100',
        creditAccount: '1500',
        amountCents: 1_000_000n,
        rationale: 'IRC Sec 179 accelerated expensing',
        effectiveDate: '2026-12-31',
        authorityRef: 'IRC-179',
        reversible: true,
        taxDiffKind: 'temporary',
      });
      // Bank-covenant addback
      store.addAdjustment({
        lensId: 'bank_covenant',
        kind: 'covenant_addback',
        debitAccount: '3000',
        creditAccount: '5000',
        amountCents: 500_000n,
        rationale: 'One-time restructuring addback permitted by lender',
        effectiveDate: '2026-12-31',
        authorityRef: 'LOAN-AGR-4.2',
        reversible: true,
      });

      const allAdjs = store.listAdjustments();
      const cmp1 = computeLensComparison(books, lenses, '2026-12-31', allAdjs);
      const cmp2 = computeLensComparison(books, lenses, '2026-12-31', allAdjs);

      // Base GL is completely untouched
      assert.deepEqual(books.trialBalance(), baseBefore);
      // Determinism (FM-018)
      assert.equal(cmp1.projections[1]?.policyHash, cmp2.projections[1]?.policyHash);
      // Exact Book-to-Tax M-1/M-3 tie-out to the penny
      const bookProj = cmp1.projections.find((p) => p.lens.id === 'book')!;
      const taxProj = cmp1.projections.find((p) => p.lens.id === 'tax')!;
      assert.ok(cmp1.bookToTaxBridge !== null);
      assert.equal(cmp1.bookToTaxBridge.bookNetIncomeCents, bookProj.incomeStatement.netIncomeCents);
      assert.equal(cmp1.bookToTaxBridge.totalPermanentCents, 200_000n);
      assert.equal(cmp1.bookToTaxBridge.totalTemporaryCents, -1_000_000n);
      assert.equal(cmp1.bookToTaxBridge.taxableIncomeCents, taxProj.incomeStatement.netIncomeCents);
      assert.equal(taxProj.trialBalance.balanced, true);

      // Effective-date filtering excludes 2026-12-31 adjustments when asOf is 2026-06-30
      const midYear = projectLens(books, lenses[1]!, allAdjs, '2026-06-30');
      assert.equal(midYear.adjustmentsApplied.length, 0);

      // KG integration
      const kg = ClientKnowledgeGraph.open(booksPath);
      recordLensDecisionToKg(kg, adj1, 'cpa');
      recordLensDecisionToKg(kg, adj2, 'cpa');
      recordLensDecisionToKg(kg, adj1, 'cpa'); // idempotent
      const hits = kg.search('IRC-274n');
      assert.ok(hits.length >= 1);
      kg.close();
      store.close();
    } finally {
      books.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('simulates FP&A election scenarios and detects DSCR, Leverage, Current Ratio, and Net Worth breaches', () => {
    const { dir, books } = makeFixtureBooks();
    try {
      const results = simulateFpaScenarios(books, [
        {
          id: 'capitalize',
          name: 'Capitalize Equipment (Standard)',
          electionKind: 'de_minimis_safe_harbor',
          adjustments: [],
          annualDebtServiceCents: 2_000_000n,
          totalDebtCents: 6_000_000n,
          ebitdaAddbacksCents: 400_000n,
          covenants: {
            minDscrBps: 12_500, // 1.25x
            maxLeverageBps: 30_000, // 3.00x
            minCurrentRatioBps: 15_000, // 1.50x
            minNetWorthCents: 10_000_000n,
          },
        },
        {
          id: 'sec179-heavy',
          name: 'Aggressive Section 179 Expensing',
          electionKind: 'section_179',
          adjustments: [
            {
              lensId: 'custom',
              kind: 'depreciation',
              debitAccount: '5100',
              creditAccount: '1500',
              amountCents: 4_500_000n,
              rationale: 'Full Sec 179 immediate expensing',
              effectiveDate: '2026-06-01',
              authorityRef: 'IRC-179',
              reversible: true,
            },
          ],
          annualDebtServiceCents: 2_000_000n,
          totalDebtCents: 6_000_000n,
          ebitdaAddbacksCents: 0n,
          covenants: {
            minDscrBps: 12_500,
            maxLeverageBps: 30_000,
            minNetWorthCents: 12_000_000n,
          },
        },
      ]);

      assert.equal(results.length, 2);
      assert.equal(results[0]?.anyBreach, false);
      assert.ok((results[0]?.dscrBps ?? 0) >= 12_500);
      assert.equal(results[1]?.anyBreach, true);
      const dscrMetric = results[1]?.metrics.find((m) => m.metric === 'dscr');
      assert.equal(dscrMetric?.status, 'breach');
    } finally {
      books.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('rejects hostile / malformed inputs (floats, NaN, same-account unbalanced, prototype pollution, symlinks)', () => {
    const { dir, booksPath, books } = makeFixtureBooks();
    try {
      // FM-023 float / NaN / Infinity rejection
      assert.throws(() => parseStrictCents(12.34, 'amt'), /exact integer/);
      assert.throws(() => parseStrictCents(Number.NaN, 'amt'), /exact integer/);
      assert.throws(() => parseStrictCents(Number.POSITIVE_INFINITY, 'amt'), /exact integer/);
      assert.throws(() => parseStrictCents('12.50', 'amt'), /exact integer/);
      assert.equal(parseStrictCents('5000', 'amt'), 5000n);
      assert.equal(parseStrictCents(5000, 'amt'), 5000n);

      // Prototype pollution lens IDs
      assert.throws(() => createCustomLens({ id: '__proto__', name: 'bad' }), /lensId|id/);
      assert.throws(() => createCustomLens({ id: 'constructor', name: 'bad' }), /id/);
      assert.throws(() => createCustomLens({ id: 'book', name: 'dup' }), /reserved/);

      const store = MultiBookStore.open(booksPath);
      // Same debit & credit account rejected
      assert.throws(
        () =>
          store.addAdjustment({
            lensId: 'tax',
            kind: 'book_to_tax',
            debitAccount: '5000',
            creditAccount: '5000',
            amountCents: 100n,
            rationale: 'no-op',
            effectiveDate: '2026-05-01',
            authorityRef: 'X',
            reversible: true,
          }),
        /distinct accounts/,
      );
      // Zero/negative amountCents rejected
      assert.throws(
        () =>
          store.addAdjustment({
            lensId: 'tax',
            kind: 'book_to_tax',
            debitAccount: '5000',
            creditAccount: '1000',
            amountCents: 0n,
            rationale: 'zero',
            effectiveDate: '2026-05-01',
            authorityRef: 'X',
            reversible: true,
          }),
        /positive integer/,
      );
      // Unknown COA account rejected on projection
      const badAdj = store.addAdjustment({
        lensId: 'tax',
        kind: 'book_to_tax',
        debitAccount: '9999',
        creditAccount: '1000',
        amountCents: 100n,
        rationale: 'bad acct',
        effectiveDate: '2026-05-01',
        authorityRef: 'X',
        reversible: true,
      });
      assert.throws(() => projectLens(books, BUILT_IN_LENSES.get('tax')!, [badAdj]), /does not exist/);

      // FM-029 NaN / negative covenant threshold rejected
      assert.throws(
        () =>
          simulateFpaScenario(books, {
            id: 'bad-cov',
            name: 'Bad',
            electionKind: 'custom',
            adjustments: [],
            annualDebtServiceCents: 100n,
            totalDebtCents: 100n,
            covenants: { minDscrBps: Number.NaN },
          }),
        /finite positive integer/,
      );
      store.close();

      // FM-031 symlink rejection on MultiBookStore
      const symBooks = join(dir, 'sym.sqlite');
      const target = join(dir, 'real.txt');
      writeFileSync(target, 'x', 'utf8');
      symlinkSync(target, multiBookStorePath(symBooks));
      assert.throws(() => MultiBookStore.open(symBooks), /symlink/);
    } finally {
      books.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
