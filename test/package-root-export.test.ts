import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import * as root from '../src/index.ts';

describe('package root export', () => {
  it('declares a "." export that points at the built barrel with types', () => {
    const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as {
      exports: Record<string, { types?: string; default?: string } | string>;
    };
    const entry = pkg.exports['.'];
    assert.equal(typeof entry, 'object');
    if (typeof entry === 'object') {
      assert.equal(entry.types, './dist/index.d.ts');
      assert.equal(entry.default, './dist/index.js');
    }
    assert.equal(typeof pkg.exports['./core'], 'object');
  });

  it('re-exports the core Books API and exchange helpers from the root barrel', () => {
    assert.equal(typeof root.Books, 'function');
    assert.equal(typeof root.form1099NecThresholdCents, 'function');
    assert.equal(typeof root.serializeExchange, 'function');
    assert.equal(root.form1099NecThresholdCents(2026), 200_000n);
  });
});
