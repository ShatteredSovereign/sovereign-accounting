import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { buildDesignSystemCss } from '../src/ui/design-system/tokens.ts';

describe('responsive accounting layout', () => {
  it('wraps narrow-window navigation into six aligned columns without horizontal scrolling', () => {
    const css = buildDesignSystemCss();
    const start = css.indexOf('@media (max-width: 900px)');
    assert.notEqual(start, -1);
    const narrow = css.slice(start, css.indexOf('.sov-main { transition', start));
    assert.ok(narrow.includes('.sov-nav { flex: 0 0 auto; display: grid; grid-template-columns: repeat(6, minmax(0, 1fr));'));
    assert.ok(narrow.includes('overflow-x: hidden; overflow-y: auto;'));
    assert.ok(!narrow.includes('.sov-nav { flex-direction: row; overflow-x: auto;'));
  });

  it('wraps license terms within the main content area', () => {
    const css = buildDesignSystemCss();
    assert.ok(css.includes('.sov-terms-box, .sov-main pre { box-sizing: border-box; max-width: 100%; white-space: pre-wrap; overflow-wrap: anywhere; }'));
    assert.ok(css.includes('.sov-main > * { min-width: 0; max-width: 100%;'));
  });
});
