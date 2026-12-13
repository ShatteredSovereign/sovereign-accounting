import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';
import { formatEntryNo, formatRef, formatSourceNo, parseRef } from '../src/core/refs.ts';
import * as v from '../src/core/validate.ts';

describe('refs', () => {
  it('parses and formats every kind', () => {
    for (const r of ['je:12', 'proposal:3', 'sig:4', 'acct:1000', 'acct:6100-01', 'src:S-0001', 'tb:2025-12-31']) {
      assert.equal(formatRef(parseRef(r)), r);
    }
    assert.equal(formatEntryNo(7), 'JE-0007');
    assert.equal(formatSourceNo(12), 'S-0012');
  });

  it('refuses malformed refs', () => {
    for (const r of ['je', 'je:0', 'je:01', 'je:-1', 'je:1.5', 'x:1', 'src:S-1', 'acct:１０００', 'tb:2025-02-30', 'proposal:']) {
      assert.throws(() => parseRef(r), { code: 'INVALID_INPUT' }, r);
    }
  });
});

describe('validation', () => {
  it('dates must be real calendar dates', () => {
    assert.equal(v.isoDate('2024-02-29'), '2024-02-29');
    for (const d of ['2025-02-29', '2025-13-01', '25-01-01', '2025-1-1', '2025-01-01T00:00:00Z', 20250101]) assert.throws(() => v.isoDate(d));
  });

  it('handles and account numbers are ASCII only', () => {
    assert.equal(v.handle('pat.example-1'), 'pat.example-1');
    for (const h of ['Pat', '-pat', 'pаt', 'pat smith', '', 'x'.repeat(65)]) assert.throws(() => v.handle(h), /./, h);
    for (const n of ['１０００', '1000 ', '10a0', '', '1000-']) assert.throws(() => v.accountNumber(n), /./, n);
  });

  it('free text refuses control and direction-override characters and normalises to NFC', () => {
    assert.equal(v.text('cafe\u0301', 'memo', 50), 'café');
    for (const t of ['a\u0000b', 'a\nb', 'ab\u202e', ' lead', 'trail ', '', '   ']) assert.throws(() => v.text(t, 'memo', 50), /./, JSON.stringify(t));
    assert.throws(() => v.text('x'.repeat(51), 'memo', 50));
    assert.equal(v.optionalText(undefined, 'm', 5), null);
  });

  it('timestamps must be ISO UTC', () => {
    assert.throws(() => v.isoTimestamp('2025-01-01 00:00:00'));
    assert.equal(v.isoTimestamp('2025-01-01T00:00:00.000Z'), '2025-01-01T00:00:00.000Z');
  });

  it('positive integers', () => {
    assert.equal(v.optionalPositiveInt(undefined, 'p'), null);
    for (const n of [0, -1, 1.5, '1', NaN]) assert.throws(() => v.positiveInt(n, 'p'));
  });
});
