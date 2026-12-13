import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';
import fc from 'fast-check';
import { canonicalize } from '../src/core/canonical.ts';

describe('canonical JSON', () => {
  it('sorts keys and removes whitespace', () => {
    assert.equal(canonicalize({ b: 1, a: [true, null, 'x'] }), '{"a":[true,null,"x"],"b":1}');
  });

  it('sorts keys by UTF-16 code units as RFC 8785 requires', () => {
    assert.equal(canonicalize({ '\u20ac': 1, '\r': 2, '\ud83d\ude00': 3, '\ufb33': 4, '1': 5 }), '{"\\r":2,"1":5,"\u20ac":1,"\ud83d\ude00":3,"\ufb33":4}');
  });

  it('escapes strings the same way JSON.stringify does', () => {
    assert.equal(canonicalize('a"b\\c\n\u0001'), JSON.stringify('a"b\\c\n\u0001'));
  });

  it('writes -0 as 0', () => {
    assert.equal(canonicalize(-0), '0');
  });

  it('refuses floats, bigint, undefined, NaN and class instances', () => {
    for (const v of [0.5, NaN, Infinity, 2 ** 53, 1n, undefined, new Date(0), new Map(), () => 1, Symbol('x'), { a: undefined }]) {
      assert.throws(() => canonicalize(v), { code: 'INVALID_INPUT' });
    }
  });

  it('refuses absurd nesting', () => {
    let v: unknown = 1;
    for (let i = 0; i < 100; i++) v = [v];
    assert.throws(() => canonicalize(v), /nested too deeply/);
  });

  it('is stable under key order and round-trips through JSON.parse (property)', () => {
    const json = fc.jsonValue().filter((v) => {
      try {
        canonicalize(v);
        return true;
      } catch {
        return false;
      }
    });
    fc.assert(fc.property(json, (v) => canonicalize(JSON.parse(canonicalize(v))) === canonicalize(v)));
  });
});
