import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { Books } from '../../src/core/index.ts';
import { buildPeriodCloseReview, monthEndOf, periodCloseReviewCsv } from '../../src/workpapers/period-close-review.ts';
import { postVia, rentDraft, smallBooks } from '../helpers.ts';

describe('period close review', () => {
  it('never auto-rolls a period and lists month-end options from posted activity', () => {
    const { books, src } = smallBooks();
    postVia(books, rentDraft(src, 100_000n, '2025-01-03'));
    const review = buildPeriodCloseReview(books, { throughDate: '2025-01-31', taxYear: 2025 });
    assert.equal(review.autoRollover, false);
    assert.equal(review.lock.closedThrough, null);
    assert.equal(review.selectedThrough, '2025-01-31');
    assert.ok(review.periods.some((period) => period.throughDate === '2025-01-31' && period.status === 'open'));
    assert.equal(monthEndOf('2024-02-01'), '2024-02-29');
    assert.equal(monthEndOf('2025-02-01'), '2025-02-28');
    books.close();
  });

  it('surfaces late backdates, forensic findings, and spreadsheet-safe CSV', () => {
    const { books, dir, src } = smallBooks();
    const late = books.propose({
      ...rentDraft(src, 25_000n, '2025-12-31'),
      memo: '=CMD()',
      confirmBackdate: true,
    }, 'bot');
    const ref = `proposal:${String(late.id)}`;
    books.sign({ subject: ref, role: 'approver', statement: 'ok', contentHash: books.subject(ref).contentHash }, 'alex');
    books.post(late.id, 'alex');
    const review = buildPeriodCloseReview(books, { throughDate: '2025-12-31', taxYear: 2025 });
    assert.ok(review.exceptions.lateBackdatedEntries.some((row) => row.effectiveDate === '2025-12-31'));
    assert.ok(review.blockerCount > 0);
    const csv = periodCloseReviewCsv(review);
    assert.match(csv, /late_backdate/);
    assert.match(csv, /'=CMD\(\)/);
    writeFileSync(join(dir, 'exceptions.csv'), csv);
    books.close();
  });

  it('fails closed on a bad through-date or tax year', () => {
    const { books } = smallBooks();
    assert.throws(() => buildPeriodCloseReview(books, { throughDate: '2025-13-01' }), /calendar date|look like/);
    assert.throws(() => buildPeriodCloseReview(books, { taxYear: 12.5 }), /taxYear/);
    books.close();
  });

  it('records seat, actor, reason, and timestamp on lock and reopen', () => {
    const { books, path } = smallBooks();
    books.closePeriod({ throughDate: '2025-01-31', reason: 'January close', seatId: 'seat-partner' }, 'alex');
    const locked = books.periodLock();
    assert.equal(locked.closedThrough, '2025-01-31');
    assert.equal(locked.history[0]?.by, 'alex');
    assert.equal(locked.history[0]?.seatId, 'seat-partner');
    assert.equal(locked.history[0]?.reason, 'January close');
    assert.match(locked.history[0]?.at ?? '', /^2026-/);
    books.reopenPeriod({ newClosedThrough: null, reason: 'Need adjusting work', seatId: 'seat-partner' }, 'alex');
    const opened = Books.open(path);
    try {
      assert.equal(opened.periodLock().closedThrough, null);
      assert.equal(opened.periodLock().history[1]?.action, 'reopen');
      assert.equal(opened.periodLock().history[1]?.seatId, 'seat-partner');
      assert.equal(opened.verify().ok, true);
    } finally {
      opened.close();
    }
    books.close();
  });
});
