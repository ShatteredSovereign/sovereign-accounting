import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { splitTrialBalanceColumns } from '../src/core/index.ts';
import { postVia, smallBooks } from './helpers.ts';

function booksWithEquityAndAr(): ReturnType<typeof smallBooks> {
  const ctx = smallBooks();
  ctx.books.addAccount({ number: '1100', name: 'Accounts Receivable', class: 'A' }, 'alex');
  ctx.books.addAccount({ number: '3000', name: 'Owner Equity', class: 'E' }, 'alex');
  ctx.books.addAccount({ number: '3100', name: 'Retained Earnings', class: 'E' }, 'alex');
  return ctx;
}

describe('trial balance buckets abnormal balances into the opposite column', () => {
  it('splits signed balances so debit and credit columns stay non-negative', () => {
    assert.deepEqual(splitTrialBalanceColumns(150_000n), { debitCents: 150_000n, creditCents: 0n });
    assert.deepEqual(splitTrialBalanceColumns(-150_000n), { debitCents: 0n, creditCents: 150_000n });
    assert.deepEqual(splitTrialBalanceColumns(0n), { debitCents: 0n, creditCents: 0n });
  });

  it('puts overdrawn cash on the credit side and keeps the trial balance tied', () => {
    const { books, src } = booksWithEquityAndAr();
    try {
      postVia(books, {
        date: '2026-03-01',
        memo: 'Owner funding',
        lines: [{ account: '1000', amountCents: 50_000n }, { account: '3000', amountCents: -50_000n }],
        cites: [{ source: src, line: 2, quote: 'Rent January' }],
      });
      postVia(books, {
        date: '2026-03-02',
        memo: 'Overdraft rent',
        lines: [{ account: '6100', amountCents: 200_000n }, { account: '1000', amountCents: -200_000n }],
        cites: [{ source: src, line: 2, quote: 'Rent January' }],
      });
      const tb = books.trialBalance();
      const cash = tb.rows.find((row) => row.account === '1000');
      assert.equal(cash?.balanceCents, -150_000n);
      assert.equal(cash?.debitCents, 0n);
      assert.equal(cash?.creditCents, 150_000n);
      assert.equal(tb.totalDebitCents, tb.totalCreditCents);
      const diffCents = tb.totalDebitCents - tb.totalCreditCents;
      assert.equal(diffCents, 0n);
      assert.equal(tb.balanced, true);
    } finally {
      books.close();
    }
  });

  it('puts debit-balance equity and retained earnings on the debit side', () => {
    const { books, src } = booksWithEquityAndAr();
    try {
      postVia(books, {
        date: '2026-03-01',
        memo: 'Owner funding',
        lines: [{ account: '1000', amountCents: 80_000n }, { account: '3000', amountCents: -80_000n }],
        cites: [{ source: src, line: 2, quote: 'Rent January' }],
      });
      postVia(books, {
        date: '2026-03-03',
        memo: 'Equity draw beyond capital',
        lines: [{ account: '3000', amountCents: 120_000n }, { account: '1000', amountCents: -120_000n }],
        cites: [{ source: src, line: 2, quote: 'Rent January' }],
      });
      postVia(books, {
        date: '2026-03-04',
        memo: 'Retained earnings deficit distribution',
        lines: [{ account: '3100', amountCents: 25_000n }, { account: '1000', amountCents: -25_000n }],
        cites: [{ source: src, line: 2, quote: 'Rent January' }],
      });
      const tb = books.trialBalance();
      const equity = tb.rows.find((row) => row.account === '3000');
      const retained = tb.rows.find((row) => row.account === '3100');
      assert.equal(equity?.balanceCents, 40_000n);
      assert.equal(equity?.debitCents, 40_000n);
      assert.equal(equity?.creditCents, 0n);
      assert.equal(retained?.debitCents, 25_000n);
      assert.equal(retained?.creditCents, 0n);
      assert.equal(tb.totalDebitCents, tb.totalCreditCents);
      assert.equal(tb.totalDebitCents - tb.totalCreditCents, 0n);
      assert.equal(tb.balanced, true);
    } finally {
      books.close();
    }
  });

  it('puts credit-balance accounts receivable on the credit side', () => {
    const { books, src } = booksWithEquityAndAr();
    try {
      postVia(books, {
        date: '2026-03-01',
        memo: 'Customer overpayment',
        lines: [{ account: '1000', amountCents: 30_000n }, { account: '1100', amountCents: -30_000n }],
        cites: [{ source: src, line: 3, quote: 'Customer deposit' }],
      });
      const tb = books.trialBalance();
      const ar = tb.rows.find((row) => row.account === '1100');
      assert.equal(ar?.balanceCents, -30_000n);
      assert.equal(ar?.debitCents, 0n);
      assert.equal(ar?.creditCents, 30_000n);
      assert.equal(tb.totalDebitCents, tb.totalCreditCents);
      assert.equal(tb.totalDebitCents - tb.totalCreditCents, 0n);
      assert.equal(tb.balanced, true);
    } finally {
      books.close();
    }
  });
});
