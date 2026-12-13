// A tiny stand-in for the expect() matchers the ported feedback tests use, on top of node:assert.
import assert from 'node:assert/strict';

interface Matchers {
  toBe(expected: unknown): void;
  toEqual(expected: unknown): void;
  toContain(expected: unknown): void;
  toHaveLength(expected: number): void;
  toMatch(expected: RegExp | string): void;
  toMatchObject(expected: Record<string, unknown>): void;
  toBeNull(): void;
  toBeLessThan(expected: number): void;
  toBeLessThanOrEqual(expected: number): void;
  toThrow(): void;
  readonly not: Omit<Matchers, 'not'>;
}

function contains(actual: unknown, expected: unknown): boolean {
  if (typeof actual === 'string') return actual.includes(String(expected));
  if (Array.isArray(actual)) return actual.includes(expected);
  throw new Error('toContain needs a string or an array');
}

export function expect(actual: unknown): Matchers {
  const make = (negate: boolean): Omit<Matchers, 'not'> => {
    const check = (ok: boolean, message: string): void => {
      assert.ok(negate ? !ok : ok, message);
    };
    const show = (v: unknown): string => JSON.stringify(v) ?? String(v);
    return {
      toBe: (e) => { check(Object.is(actual, e), `${show(actual)} is ${negate ? '' : 'not '}${show(e)}`); },
      toEqual: (e) => {
        if (typeof e === 'object' && e !== null && '__arrayContaining' in e) {
          const wanted = (e as { __arrayContaining: unknown[] }).__arrayContaining;
          check(Array.isArray(actual) && wanted.every((w) => actual.includes(w)), `${show(actual)} does not contain all of ${show(wanted)}`);
          return;
        }
        let same = true;
        try { assert.deepEqual(actual, e); } catch { same = false; }
        check(same, `${show(actual)} does not deep-equal ${show(e)}`);
      },
      toContain: (e) => { check(contains(actual, e), `${show(actual)} does ${negate ? '' : 'not '}contain ${show(e)}`); },
      toHaveLength: (e) => { check((actual as { length: number }).length === e, `length is not ${e}`); },
      toMatch: (e) => { check(typeof e === 'string' ? String(actual).includes(e) : e.test(String(actual)), `${show(actual)} does not match ${String(e)}`); },
      toMatchObject: (e) => {
        const a = actual as Record<string, unknown>;
        let same = true;
        for (const [k, v] of Object.entries(e)) { try { assert.deepEqual(a[k], v); } catch { same = false; } }
        check(same, `${show(actual)} does not match ${show(e)}`);
      },
      toBeNull: () => { check(actual === null, `${show(actual)} is not null`); },
      toBeLessThan: (e) => { check((actual as number) < e, `${show(actual)} is not < ${e}`); },
      toBeLessThanOrEqual: (e) => { check((actual as number) <= e, `${show(actual)} is not <= ${e}`); },
      toThrow: () => {
        let threw = false;
        try { (actual as () => unknown)(); } catch { threw = true; }
        check(threw, 'did not throw');
      },
    };
  };
  return { ...make(false), not: make(true) };
}

expect.arrayContaining = (items: unknown[]): { __arrayContaining: unknown[] } => ({ __arrayContaining: items });
