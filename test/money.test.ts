import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';
import fc from 'fast-check';
import { formatMoney, MAX_ABS_CENTS, parseMoney } from '../src/core/money.ts';
import { assertCents, sumCents } from '../src/core/money.ts';

describe('money', () => {
  it('parses plain decimal amounts into cents', () => {
    assert.equal(parseMoney('0'), 0n);
    assert.equal(parseMoney('1250'), 125000n);
    assert.equal(parseMoney('1250.5'), 125050n);
    assert.equal(parseMoney('-0.07'), -7n);
    assert.equal(parseMoney('9999999999999.99'), 999999999999999n);
  });

  it('refuses everything that is not exactly whole cents', () => {
    const bad = ['', ' 1', '1 ', '+1', '1.005', '1e3', '1E3', '1,000', '$5', '01', '1.', '.5', '--1', 'NaN', 'Infinity', '0x10',
      '١٢٣', '１２３', '12\u200b3', '10000000000000', '-10000000000000.00'];
    for (const b of bad) assert.throws(() => parseMoney(b), { code: 'INVALID_INPUT' }, b);
  });

  it('refuses floats and other non-strings instead of converting them', () => {
    for (const v of [0.1 + 0.2, 1.5, 100, null, undefined, 10n]) assert.throws(() => parseMoney(v), { code: 'INVALID_INPUT' });
  });

  it('says why when there are too many decimals', () => {
    assert.throws(() => parseMoney('10.125'), /more than two decimals/);
  });

  it('normalises negative zero to zero', () => {
    assert.equal(parseMoney('-0'), 0n);
    assert.equal(parseMoney('-0.00'), 0n);
  });

  it('assertCents accepts only in-range bigints', () => {
    assert.equal(assertCents(5n), 5n);
    assert.throws(() => assertCents(5), { code: 'INVALID_INPUT' });
    assert.throws(() => assertCents(MAX_ABS_CENTS + 1n), { code: 'INVALID_INPUT' });
    assert.throws(() => assertCents(-MAX_ABS_CENTS - 1n), { code: 'INVALID_INPUT' });
    assert.throws(() => assertCents(2n ** 64n), { code: 'INVALID_INPUT' });
  });

  it('formats with and without grouping', () => {
    assert.equal(formatMoney(-123456789n), '-1234567.89');
    assert.equal(formatMoney(-123456789n, { grouping: true }), '-1,234,567.89');
    assert.equal(formatMoney(5n), '0.05');
    assert.equal(formatMoney(0n), '0.00');
  });

  it('sums', () => {
    assert.equal(sumCents([1n, 2n, -3n]), 0n);
  });

  it('round-trips every in-range amount (property)', () => {
    fc.assert(fc.property(fc.bigInt({ min: -MAX_ABS_CENTS + 1n, max: MAX_ABS_CENTS - 1n }), (c) => parseMoney(formatMoney(c)) === c));
  });
});
