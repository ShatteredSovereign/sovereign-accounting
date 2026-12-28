import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { Script } from 'node:vm';
import { readIngestedIndex, runWholeFolderIngestion } from '../src/ingestion/engine.ts';
import { buildClientAppJs } from '../src/ui/client-app.ts';
import { renderAppShell, renderLeftNav, renderTopBar } from '../src/ui/design-system/layout.ts';
import { buildDesignSystemCss } from '../src/ui/design-system/tokens.ts';
import { formatIngestionSummary } from '../src/ui/screens/ingestion.ts';
import { startSaUiServer } from '../src/ui/server.ts';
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

describe('v6 viewport shell, billing gaps, sticky ingestion headers, and status copy', () => {
  it('locks the app shell to the viewport so only main and the sidebar scroll independently', () => {
    const css = buildDesignSystemCss();
    assert.match(css, /html, body \{[^}]*height: 100%; overflow: hidden;/);
    assert.match(css, /\.sov-shell \{ height: 100vh; display: flex; flex-direction: column; overflow: hidden; \}/);
    assert.match(css, /\.sov-topbar \{ flex-shrink: 0;[^}]*background: var\(--sov-bg-surface\);[^}]*z-index: 30;/);
    assert.match(css, /\.sov-workspace \{ flex: 1; min-height: 0; display: flex; overflow: hidden; \}/);
    assert.match(css, /\.sov-sidebar \{ flex: 0 0 240px; height: 100%; overflow: hidden; display: flex; flex-direction: column;/);
    assert.match(css, /\.sov-nav \{[^}]*overflow-y: auto;/);
    assert.match(css, /\.sov-sidebar-footer \{ margin-top: auto; flex-shrink: 0;/);
    assert.match(css, /\.sov-main \{ flex: 1; min-width: 0; min-height: 0; overflow-y: auto;/);
    assert.match(css, /\.sov-main::before \{ content: ''; display: block; height: 20px; flex-shrink: 0; \}/);
    assert.match(css, /\.sov-disclaimer-bar \{ flex-shrink: 0;/);
    assert.match(css, /\.sov-license-billing-links \{ display: flex; flex-wrap: wrap; gap: 8px 12px;/);
    assert.match(css, /\.sov-table thead th \{ position: sticky; top: 0; background: var\(--sov-bg-surface\); background-color: var\(--sov-bg-surface\);[^}]*z-index: 5;/);

    const html = renderAppShell({
      title: 'Shell',
      cssHref: '/assets/sovereign.css',
      topBarHtml: renderTopBar({ productTitle: 'Sovereign Accounting' }),
      leftNavHtml: renderLeftNav([{ id: 'ingestion', label: 'Legacy Ingestion', href: '/ingestion' }]),
      sidebarFooterHtml: '<div class="sov-sidebar-footer">Support</div>',
      mainHtml: '<p>Main</p>',
      disclaimerBarHtml: '<footer class="sov-disclaimer-bar">Local-only workspace</footer>',
    });
    assert.match(html, /<div class="sov-shell">/);
    assert.match(html, /<div class="sov-workspace"><aside class="sov-sidebar">/);
    assert.match(html, /<main class="sov-main">/);
    assert.match(html, /class="sov-disclaimer-bar"/);
    const js = buildClientAppJs();
    assert.doesNotThrow(() => new Script(js));
  });

  it('spaces License & Billing links and keeps Support Info in the sidebar footer', async () => {
    const workDir = tempDir();
    const dataDir = tempDir();
    const srv = await startSaUiServer({ dir: workDir, dataDir, port: 0 });
    try {
      await acceptAndSetup(srv.url, srv.csrfToken, 'Billing Gap LLC');
      const page = await (await fetch(`${srv.url}/ingestion`)).text();
      const sidebarAt = page.indexOf('<aside class="sov-sidebar">');
      const footerAt = page.indexOf('class="sov-sidebar-footer"');
      const billingAt = page.indexOf('class="sov-license-billing-links"');
      const mainAt = page.indexOf('<main class="sov-main">');
      assert.ok(sidebarAt >= 0 && footerAt > sidebarAt && billingAt > footerAt && mainAt > billingAt);
      assert.match(page, /Upgrade License \(100% Credit\)<\/a><a /);
      assert.match(page, /Manage or Cancel Renewal<\/a><a /);
      assert.match(page, /Pricing &amp; Packages/);
      assert.match(page, /data-testid="app-disclaimer"/);
      assert.match(page, /data-testid="support-info"/);
      const css = await (await fetch(`${srv.url}/assets/sovereign.css`)).text();
      assert.match(css, /\.sov-license-billing-links \{ display: flex; flex-wrap: wrap; gap: 8px 12px;/);
    } finally {
      await srv.close();
    }
  });

  it('keeps ingestion headers sticky inside the main scroll container across 26+ rows', async () => {
    const dataDir = tempDir();
    const srcDir = tempDir();
    mkdirSync(join(srcDir, 'inbox'), { recursive: true });
    writeFileSync(join(srcDir, 'clip.mp4'), 'not-a-real-video');
    writeFileSync(join(srcDir, 'clip.mkv'), 'not-a-real-video');
    writeFileSync(join(srcDir, 'notes-2025.txt'), 'Tax year 2025 invoice\n');
    writeFileSync(join(srcDir, 'plain-receipt.txt'), 'Paid on 2026-04-02 for shop supplies\n');
    for (let i = 0; i < 24; i += 1) {
      writeFileSync(join(srcDir, 'inbox', `doc-${String(i).padStart(2, '0')}.txt`), `legacy document ${String(i)}\n`);
    }
    const first = await runWholeFolderIngestion({ dataDir, sourceDir: srcDir, defaultClient: 'Sticky Header LLC' });
    assert.equal(first.skippedMedia, 2);
    const indexed = readIngestedIndex(dataDir);
    assert.ok(indexed.length >= 26);

    const workDir = tempDir();
    const srv = await startSaUiServer({ dir: workDir, dataDir, port: 0 });
    try {
      await acceptAndSetup(srv.url, srv.csrfToken, 'Sticky Header LLC');
      const rescan = await fetch(`${srv.url}/api/ingestion/run`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Sovereign-CSRF': srv.csrfToken },
        body: JSON.stringify({ sourceDir: srcDir }),
      });
      assert.equal(rescan.status, 200);
      const page = await (await fetch(`${srv.url}/ingestion`)).text();
      assert.match(page, /data-testid="ingestion-index-table"/);
      assert.match(page, /<thead><tr><th>Filename<\/th>/);
      assert.match(page, /Show all \(\d+\)/);
      const css = buildDesignSystemCss();
      assert.match(css, /\.sov-table-wrap \{ overflow: visible;/);
      assert.match(css, /\.sov-table thead th \{ position: sticky; top: 0; background: var\(--sov-bg-surface\);/);
      assert.doesNotMatch(page, /Ingested 0 docs/);
      assert.match(page, new RegExp(`${String(indexed.length)} indexed documents \\(0 new on last scan, 2 skipped\\)`));
      assert.match(page, /years: 2026, 2025/);
      assert.doesNotMatch(page, /years: none/);
    } finally {
      await srv.close();
    }
  });

  it('formats the ingestion status from indexed totals instead of a zero-doc last scan', () => {
    const indexed = [
      { taxYear: 2026 },
      { taxYear: 2025 },
      { taxYear: null },
    ];
    const summary = {
      runId: 'ing-test',
      sourceRoot: '/tmp/src',
      totalDiscovered: 5,
      newlyIngested: 0,
      skippedCheckpoint: 3,
      skippedMedia: 5,
      deduplicatedBlobs: 0,
      archivesExtracted: 0,
      errors: [],
      yearsFound: [],
      clientsFound: [],
      truncated: false,
    };
    assert.equal(
      formatIngestionSummary(summary, indexed),
      '3 indexed documents (0 new on last scan, 5 skipped) · years: 2026, 2025',
    );
    assert.equal(formatIngestionSummary(null, []), '');
    assert.equal(formatIngestionSummary(null, [{ taxYear: 2026 }]), '1 indexed document · years: 2026');
  });
});
