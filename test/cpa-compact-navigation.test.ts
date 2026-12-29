import assert from 'node:assert/strict';
import { it } from 'node:test';
import { renderLeftNav } from '../src/ui/design-system/layout.ts';

it('keeps the active accounting section visible and all other sections available', () => {
  const ids = ['home', 'transactions', 'reconcile', 'reports', 'practice', 'settings'];
  const html = renderLeftNav(ids.map((id) => ({ id, label: id, href: '/' + id, active: id === 'settings' })));
  assert.match(html, /id="sov-nav-expand"/);
  for (const id of ids) assert.ok(html.includes('data-nav-id="' + id + '"'));
  const link = (id: string) => html.match(new RegExp('<a[^>]*data-nav-id="' + id + '"[^>]*>'))?.[0] ?? '';
  assert.doesNotMatch(link('settings'), /sov-nav-secondary/);
  assert.doesNotMatch(link('home'), /sov-nav-secondary/);
  assert.match(link('practice'), /sov-nav-secondary/);
  assert.match(link('reports'), /sov-nav-secondary/);
});
