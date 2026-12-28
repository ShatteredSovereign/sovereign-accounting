import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { BUNDLED_TERMS_TEXT, TERMS_VERSION } from '../src/compliance/terms.ts';

describe('in-app Source-Available license terms', () => {
  it('cites Infinite Systems Source-Available License 1.0 and does not claim an MIT license', () => {
    const license = readFileSync(new URL('../LICENSE', import.meta.url), 'utf8');
    assert.match(license, /Infinite Systems Source-Available License 1.0/);
    assert.match(BUNDLED_TERMS_TEXT, /Infinite Systems Source-Available License 1.0/);
    assert.match(BUNDLED_TERMS_TEXT, /Commercial License/);
    assert.match(BUNDLED_TERMS_TEXT, /https:\/\/infinitesystems.org/);
    assert.doesNotMatch(BUNDLED_TERMS_TEXT, /MIT License/i);
    assert.doesNotMatch(BUNDLED_TERMS_TEXT, /AS-IS MIT LICENSE/);
    assert.equal(TERMS_VERSION, '2026-12-28.1');
  });
});
