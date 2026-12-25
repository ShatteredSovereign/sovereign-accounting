import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import {
  assertPeriodAllowsEntry,
  Books,
  closePeriod,
  createBatchRecord,
  createPeriodLockState,
  markBatchRolledBack,
  planBatchRollback,
  reopenPeriod,
} from '../src/core/index.ts';
import {
  allocateSplitCents,
  categorizeTransaction,
  FULL_SPLIT_BPS,
  validateCategorizationRule,
  type CategorizationRule,
} from '../src/rules/index.ts';

function withBooks(fn: (books: Books, dir: string) => void): void {
  const dir = mkdtempSync(join(tmpdir(), 'sa-period-rules-'));
  const books = Books.create(join(dir, 'books.sqlite'), { name: 'Period Rules Co' });
  try {
    fn(books, dir);
  } finally {
    books.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

describe('hard period locks (closed periods allow adjusting/reversing only)', () => {
  it('enforces monotonic close, blocks book/opening entries in closed periods, and allows adjusting/reversing', () => {
    let lock = createPeriodLockState();
    assertPeriodAllowsEntry(lock, '2026-01-15', 'book');

    lock = closePeriod(lock, {
      throughDate: '2026-03-31',
      by: 'cpa',
      reason: 'Q1 close completed',
      at: '2026-04-05T12:00:00Z',
    });
    assert.equal(lock.closedThrough, '2026-03-31');
    assert.equal(lock.history.length, 1);

    // Ordinary book/opening entries in closed period are refused
    assert.throws(() => assertPeriodAllowsEntry(lock, '2026-03-31', 'book'), /period through 2026-03-31 is closed/);
    assert.throws(() => assertPeriodAllowsEntry(lock, '2026-02-01', 'opening'), /period through 2026-03-31 is closed/);

    // Adjusting and reversing entries are permitted in closed period, and future dates allow book entries
    assertPeriodAllowsEntry(lock, '2026-03-31', 'adjusting');
    assertPeriodAllowsEntry(lock, '2026-03-15', 'reversing');
    assertPeriodAllowsEntry(lock, '2026-04-01', 'book');

    // Cannot move close backwards without explicit reopenPeriod
    assert.throws(
      () => closePeriod(lock, { throughDate: '2026-02-28', by: 'cpa', reason: 'back', at: '2026-04-06T00:00:00Z' }),
      /reopenPeriod/,
    );
    assert.throws(
      () => closePeriod(lock, { throughDate: '2026-06-30', by: '', reason: 'x', at: '2026-04-06T00:00:00Z' }),
      /non-empty/,
    );

    // Explicit reopen logs immutably and unlocks earlier dates
    const reopened = reopenPeriod(lock, {
      newClosedThrough: '2026-01-31',
      by: 'partner',
      reason: 'Late bank fee adjustment review',
      at: '2026-04-06T12:00:00Z',
    });
    assert.equal(reopened.closedThrough, '2026-01-31');
    assert.equal(reopened.history.length, 2);
    assertPeriodAllowsEntry(reopened, '2026-02-15', 'book');

    assert.throws(
      () => reopenPeriod(createPeriodLockState(), { newClosedThrough: null, by: 'cpa', reason: 'x', at: '2026-04-06T00:00:00Z' }),
      /no closed period/,
    );
    assert.throws(
      () => reopenPeriod(lock, { newClosedThrough: '2026-03-31', by: 'cpa', reason: 'x', at: '2026-04-06T00:00:00Z' }),
      /earlier than current/,
    );
    assert.throws(
      () => reopenPeriod(lock, { newClosedThrough: null, by: 'cpa', reason: ' ', at: '2026-04-06T00:00:00Z' }),
      /non-empty/,
    );
  });
});

describe('atomic batch_id bulk rollback planning with idempotency guard', () => {
  it('plans balanced reversing drafts for every entry in a batch and prevents double rollback', () => {
    withBooks((books, dir) => {
      books.addActor({ handle: 'owner', kind: 'human', displayName: 'Owner' });
      books.addAccount({ number: '1000', name: 'Checking', class: 'A' }, 'owner');
      books.addAccount({ number: '6300', name: 'Software', class: 'X' }, 'owner');
      const srcPath = join(dir, 'stmt.txt');
      writeFileSync(srcPath, 'Row 1 Cloud 50.00\nRow 2 Cloud 75.00\n');
      const src = books.addSource({ path: srcPath }, 'owner');

      const postedNos: number[] = [];
      for (const [line, cents, quote] of [
        [1, 5_000n, 'Row 1 Cloud 50.00'],
        [2, 7_500n, 'Row 2 Cloud 75.00'],
      ] as const) {
        const p = books.propose(
          {
            date: '2026-05-01',
            memo: quote,
            lines: [
              { account: '6300', amountCents: cents },
              { account: '1000', amountCents: -cents },
            ],
            cites: [{ source: src.displayNo, line, quote }],
          },
          'owner',
        );
        const sub = books.subject(`proposal:${p.id}`);
        books.sign({ subject: sub.ref, role: 'approver', statement: 'OK', contentHash: sub.contentHash }, 'owner');
        postedNos.push(books.post(p.id, 'owner').number);
      }

      const batch = createBatchRecord({
        batchId: 'B-2026-0001',
        label: 'May cloud import',
        createdBy: 'owner',
        createdAt: '2026-05-02T00:00:00Z',
        entryNumbers: postedNos,
      });
      const plan = planBatchRollback(books, batch, {
        rollbackDate: '2026-05-03',
        reason: 'Wrong bank account selected',
      });
      assert.equal(plan.drafts.length, 2);

      // Post every rollback draft and verify balances tie back to exactly zero
      for (const draft of plan.drafts) {
        const rp = books.propose(draft, 'owner');
        const sub = books.subject(`proposal:${rp.id}`);
        books.sign({ subject: sub.ref, role: 'approver', statement: 'Rollback', contentHash: sub.contentHash }, 'owner');
        books.post(rp.id, 'owner');
      }
      const tb = books.trialBalance();
      assert.equal(tb.totalDebitCents, 0n);
      assert.equal(tb.totalCreditCents, 0n);

      const rolled = markBatchRolledBack(batch, '2026-05-03T12:00:00Z');
      assert.equal(rolled.version, 2);
      assert.throws(() => planBatchRollback(books, rolled, { rollbackDate: '2026-05-04', reason: 'retry' }), /already rolled back/);
      assert.throws(() => markBatchRolledBack(rolled, '2026-05-04T00:00:00Z'), /already marked rolled back/);

      assert.throws(() => createBatchRecord({ ...batch, batchId: 'bad id!' }), /invalid batchId/);
      assert.throws(() => createBatchRecord({ ...batch, entryNumbers: [] }), /at least one/);
      assert.throws(() => createBatchRecord({ ...batch, entryNumbers: [-1] }), /positive integers/);
      assert.throws(() => planBatchRollback(books, batch, { rollbackDate: '2026-05-03', reason: '' }), /non-empty/);
    });
  });
});

describe('deterministic categorization & exact-cent split-transaction rules engine', () => {
  const rules: readonly CategorizationRule[] = [
    {
      id: 'R-AWS-SPLIT',
      priority: 10,
      matchContains: ['aws', 'cloud'],
      direction: 'outflow',
      minAbsCents: 100n,
      maxAbsCents: 500_000n,
      splits: [
        { account: '6300', basisPoints: 3333, memo: 'R&D cloud share' },
        { account: '6310', basisPoints: 3333, memo: 'Prod hosting share' },
        { account: '6320', basisPoints: 3334, memo: 'Ops share' },
      ],
    },
    {
      id: 'R-STRIPE-IN',
      priority: 20,
      matchContains: ['stripe'],
      direction: 'inflow',
      splits: [{ account: '4000', basisPoints: FULL_SPLIT_BPS }],
    },
  ];

  it('allocates odd-cent splits with exact penny conservation (FM-018, FM-023)', () => {
    const legs = allocateSplitCents(100n, [
      { account: '6300', basisPoints: 3333 },
      { account: '6310', basisPoints: 3333 },
      { account: '6320', basisPoints: 3334 },
    ]);
    assert.equal(legs.reduce((s, l) => s + l.amountCents, 0n), 100n);
    assert.equal(legs[0]?.amountCents, 33n);
    assert.equal(legs[1]?.amountCents, 33n);
    assert.equal(legs[2]?.amountCents, 34n);
  });

  it('matches deterministic split rule, routes ambiguous ties and unmatched rows to review queue', () => {
    const matched = categorizeTransaction(
      {
        date: '2026-06-01',
        description: 'AWS Cloud Services Invoice',
        amountCents: -10_001n,
        bankAccount: '1000',
        fallbackOffsetAccount: '6900',
        source: 'S-0001',
        line: 2,
        quote: 'AWS Cloud Services Invoice',
      },
      rules,
    );
    assert.equal(matched.status, 'matched');
    assert.equal(matched.needsReview, false);
    assert.deepEqual(matched.matchedRuleIds, ['R-AWS-SPLIT']);
    const lineSum = matched.draft.lines.reduce((s, l) => s + l.amountCents, 0n);
    assert.equal(lineSum, 0n);

    // Unmatched falls back to suspense with needsReview = true
    const fallback = categorizeTransaction(
      {
        date: '2026-06-02',
        description: 'Mystery Vendor #99',
        amountCents: -2_500n,
        bankAccount: '1000',
        fallbackOffsetAccount: '6900',
        source: 'S-0001',
        line: 3,
      },
      rules,
    );
    assert.equal(fallback.status, 'fallback');
    assert.equal(fallback.needsReview, true);

    // Ambiguous equal-priority rules refuse silent guessing
    const tiedRules: readonly CategorizationRule[] = [
      { id: 'T1', priority: 5, matchContains: ['coffee'], direction: 'any', splits: [{ account: '6500', basisPoints: FULL_SPLIT_BPS }] },
      { id: 'T2', priority: 5, matchContains: ['coffee'], direction: 'any', splits: [{ account: '6300', basisPoints: FULL_SPLIT_BPS }] },
    ];
    const ambig = categorizeTransaction(
      {
        date: '2026-06-03',
        description: 'Coffee Shop',
        amountCents: -550n,
        bankAccount: '1000',
        fallbackOffsetAccount: '6900',
        source: 'S-0001',
        line: 4,
      },
      tiedRules,
    );
    assert.equal(ambig.status, 'ambiguous');
    assert.equal(ambig.needsReview, true);
    assert.deepEqual(ambig.matchedRuleIds, ['T1', 'T2']);
  });

  it('fails closed on invalid rules, non-10000 basis points, NaN priorities, and zero-cent tx', () => {
    assert.throws(
      () => validateCategorizationRule({ id: '', priority: 1, matchContains: ['a'], direction: 'any', splits: [{ account: '6000', basisPoints: 10000 }] }),
      /non-empty/,
    );
    assert.throws(
      () => validateCategorizationRule({ id: 'R1', priority: Number.NaN, matchContains: ['a'], direction: 'any', splits: [{ account: '6000', basisPoints: 10000 }] }),
      /finite integer/,
    );
    assert.throws(
      () => validateCategorizationRule({ id: 'R1', priority: 1, matchContains: [], direction: 'any', splits: [{ account: '6000', basisPoints: 10000 }] }),
      /matchContains/,
    );
    assert.throws(
      () => validateCategorizationRule({ id: 'R1', priority: 1, matchContains: ['a'], direction: 'any', splits: [] }),
      /at least one split/,
    );
    assert.throws(
      () => validateCategorizationRule({ id: 'R1', priority: 1, matchContains: ['a'], direction: 'any', splits: [{ account: '6000', basisPoints: 0 }] }),
      /1..10000/,
    );
    assert.throws(
      () => validateCategorizationRule({ id: 'R1', priority: 1, matchContains: ['a'], direction: 'any', splits: [{ account: '6000', basisPoints: 9999 }] }),
      /sum to 9999/,
    );
    assert.throws(
      () => categorizeTransaction({ date: '2026-06-01', description: 'Zero', amountCents: 0n, bankAccount: '1000', fallbackOffsetAccount: '6900', source: 'S-0001', line: 1 }, rules),
      /zero-cent/,
    );
  });
});
