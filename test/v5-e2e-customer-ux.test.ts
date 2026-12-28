import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { Script } from 'node:vm';
import { matchKeyboardShortcut } from '../src/ui/design-system/client-helpers.ts';
import { buildDesignSystemCss } from '../src/ui/design-system/tokens.ts';
import { buildClientAppJs } from '../src/ui/client-app.ts';
import { startSaUiServer } from '../src/ui/server.ts';
import { runWholeFolderIngestion } from '../src/ingestion/engine.ts';
import { tempDir } from './helpers.ts';

async function acceptAndSetup(url: string, csrf: string, name: string): Promise<void> {
  await fetch(`${url}/api/terms/accept`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Sovereign-CSRF': csrf },
    body: JSON.stringify({ accepted: true, acceptedBy: 'Owner' }),
  });
  const setup = await fetch(`${url}/api/setup`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Sovereign-CSRF': csrf },
    body: JSON.stringify({ tier: 'business', name, templateId: 'sole-prop-schedule-c', ownerHandle: 'owner', ownerName: 'Owner' }),
  });
  assert.equal(setup.status, 201);
}

describe('customer click-through UX: drawer, ingestion, firm copy, shortcuts', () => {
  it('pins the AI drawer as a column with a scrolling body and bottom composer on /', async () => {
    const css = buildDesignSystemCss();
    assert.match(css, /\.sov-ai-drawer, \.sov-ai-drawer\[hidden\] \{ display: flex; flex-direction: column; height: 100%; max-height: calc\(100vh - 56px\); overflow: hidden; \}/);
    assert.match(css, /\.sov-ai-drawer-body \{ flex: 1; min-height: 0; overflow-y: auto; \}/);
    assert.match(css, /\.sov-ai-drawer-composer \{ flex-shrink: 0;/);
    const js = buildClientAppJs();
    assert.doesNotThrow(() => new Script(js));
    assert.match(js, /clearChatHistory/);
    assert.match(js, /normalizeChatTurns/);
    assert.match(js, /dedupeMetricReply/);

    const workDir = tempDir();
    const dataDir = tempDir();
    const srv = await startSaUiServer({ dir: workDir, dataDir, port: 0 });
    try {
      await acceptAndSetup(srv.url, srv.csrfToken, 'Drawer Layout LLC');
      for (const path of ['/', '/ingestion', '/firm-server', '/reports']) {
        const html = await (await fetch(`${srv.url}${path}`)).text();
        assert.match(html, /id="sov-ai-drawer" class="sov-drawer sov-ai-drawer"/);
        assert.match(html, /class="sov-card-head sov-drawer-head"/);
        assert.match(html, /data-testid="ai-drawer-body"/);
        assert.match(html, /data-testid="ai-drawer-composer"/);
        const drawer = html.slice(html.indexOf('id="sov-ai-drawer"'));
        const bodyAt = drawer.indexOf('data-testid="ai-drawer-body"');
        const historyAt = drawer.indexOf('id="sov-ai-chat-history"');
        const composerAt = drawer.indexOf('data-testid="ai-drawer-composer"');
        const inputAt = drawer.indexOf('id="sov-ai-chat-input"');
        assert.ok(bodyAt >= 0 && historyAt > bodyAt && composerAt > historyAt && inputAt > composerAt);
      }
    } finally {
      await srv.close();
    }
  });

  it('gives sticky ingestion headers an opaque surface and a visible Year column', async () => {
    const css = buildDesignSystemCss();
    assert.match(css, /\.sov-table thead \{ position: sticky; top: 0; background: var\(--sov-bg-surface\); z-index: 5; \}/);
    assert.match(css, /\.sov-table thead th \{ position: sticky; top: 0; background: var\(--sov-bg-surface\);/);
    assert.match(css, /background-color: var\(--sov-bg-surface\);/);
    assert.match(css, /z-index: 5; overflow-wrap: anywhere;/);
    assert.match(css, /border-bottom: 1px solid var\(--sov-border-strong\)/);
    assert.match(css, /\.sov-ingestion-table-wrap \{ overflow: visible; \}/);
    assert.match(css, /\.sov-main \{ flex: 1; min-width: 0; min-height: 0; overflow-y: auto;/);
    assert.match(css, /\[data-theme="dark"\] \{[^}]*--sov-bg-surface: #13131A;/);

    const dataDir = tempDir();
    const srcDir = tempDir();
    mkdirSync(join(srcDir, 'inbox'), { recursive: true });
    writeFileSync(join(srcDir, 'notes-2025.txt'), 'Tax year 2025 invoice\n');
    writeFileSync(join(srcDir, 'plain-receipt.txt'), 'Paid on 2026-04-02 for shop supplies\n');
    writeFileSync(join(srcDir, 'inbox', 'no-year-note.txt'), 'legacy document without a year\n');
    await runWholeFolderIngestion({ dataDir, sourceDir: srcDir, defaultClient: 'Year Column LLC' });

    const workDir = tempDir();
    const srv = await startSaUiServer({ dir: workDir, dataDir, port: 0 });
    try {
      await acceptAndSetup(srv.url, srv.csrfToken, 'Year Column LLC');
      const page = await (await fetch(`${srv.url}/ingestion`)).text();
      assert.match(page, /sov-ingestion-table-wrap/);
      assert.match(page, /<th>Filename<\/th><th>Category<\/th><th>Year<\/th><th>Client<\/th>/);
      assert.match(page, /data-testid="ingestion-year">2025</);
      assert.match(page, /data-testid="ingestion-year">2026</);
      assert.match(page, /data-testid="ingestion-year">—</);
      assert.match(page, /notes-2025\.txt/);
    } finally {
      await srv.close();
    }
  });

  it('tells Solo users that Multi-Seat upgrade unlocks logins, roles, and Offline TOTP 2FA', async () => {
    const workDir = tempDir();
    const dataDir = tempDir();
    const srv = await startSaUiServer({ dir: workDir, dataDir, port: 0 });
    try {
      await acceptAndSetup(srv.url, srv.csrfToken, 'Solo Upgrade LLC');
      const page = await (await fetch(`${srv.url}/firm-server`)).text();
      assert.match(page, /Zero-Login Solo Mode/);
      assert.match(page, /Partner and Staff logins/);
      assert.match(page, /role permissions/);
      assert.match(page, /Offline TOTP 2FA with printed recovery codes/);
      assert.match(page, /1-click Partner local reset/);
      assert.match(page, /btn-upgrade-firm-server/);
    } finally {
      await srv.close();
    }
  });

  it('never treats Ctrl+Shift+R or Cmd+Shift+R as the reconcile shortcut', () => {
    assert.equal(matchKeyboardShortcut({ ctrlKey: true, metaKey: false, shiftKey: true, key: 'r' }), null);
    assert.equal(matchKeyboardShortcut({ ctrlKey: false, metaKey: true, shiftKey: true, key: 'r' }), null);
    assert.equal(matchKeyboardShortcut({ ctrlKey: true, metaKey: false, shiftKey: true, key: 'R' }), null);
    assert.equal(matchKeyboardShortcut({ ctrlKey: true, metaKey: false, key: 'r' }), 'reconcile');
    const js = buildClientAppJs();
    assert.match(js, /if \(ev\.shiftKey\) return;/);
    const keydownAt = js.indexOf("document.addEventListener('keydown'");
    const shiftAt = js.indexOf('if (ev.shiftKey) return;');
    const routeAt = js.indexOf("r: '/reconcile'");
    assert.ok(keydownAt >= 0 && shiftAt > keydownAt && routeAt >= 0);
    assert.equal(js.includes("window.location.href = ROUTE_KEYS[k]"), true);
  });
});
