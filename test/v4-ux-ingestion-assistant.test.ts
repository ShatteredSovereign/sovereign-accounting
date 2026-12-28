import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { Script } from 'node:vm';
import { extractTaxYearFromText, resolveDocumentTaxYear, shouldSkipIngestionPath } from '../src/ingestion/classify.ts';
import { readIngestedIndex, runWholeFolderIngestion } from '../src/ingestion/engine.ts';
import { answerHelpWikiChat } from '../src/suite/help-chat.ts';
import { formatCashBalanceReply } from '../src/suite/tool-chat.ts';
import { buildClientAppJs } from '../src/ui/client-app.ts';
import { buildDesignSystemCss } from '../src/ui/design-system/tokens.ts';
import { startSaUiServer } from '../src/ui/server.ts';
import { Books } from '../src/core/index.ts';
import { applyCoaTemplate } from '../src/templates/coa-templates.ts';
import { postVia, tempDir } from './helpers.ts';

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

describe('assistant drawer, ingestion table, and motion polish', () => {
  it('keeps help-wiki bullets untruncated and cash replies free of a repeated amount', () => {
    const backup = answerHelpWikiChat('how do I back up?');
    const reply = backup?.reply ?? '';
    assert.match(reply, /• /);
    assert.equal(reply.includes('...'), false);
    assert.match(reply, /zero Windows DPAPI, zero TPM, and zero machine-bound encryption/);

    const dir = tempDir();
    const books = Books.create(join(dir, 'books.sqlite'), { name: 'Cash Reply Co (SYNTHETIC)' });
    try {
      books.addActor({ handle: 'alex', kind: 'human', displayName: 'Alex Test' });
      books.addActor({ handle: 'bot', kind: 'agent', displayName: 'Bot' });
      applyCoaTemplate(books, 'sole-prop-schedule-c', 'alex');
      const srcPath = join(dir, 'seed.csv');
      writeFileSync(srcPath, 'date,description,amount\n2026-03-01,Opening owner capital deposit,10000.00\n');
      const src = books.addSource({ path: srcPath }, 'alex').displayNo;
      postVia(books, {
        date: '2026-03-01',
        memo: 'Opening owner capital deposit',
        lines: [{ account: '1000', amountCents: 1_028_922n }, { account: '3000', amountCents: -1_028_922n }],
        cites: [{ source: src, line: 2, quote: 'Opening owner capital deposit' }],
      });
      const cash = formatCashBalanceReply(books);
      assert.match(cash, /Cash balance: \$10,289\.22 \(1000 Business Checking\)/);
      assert.equal(cash.split('$').length - 1, 1);
    } finally {
      books.close();
    }
  });

  it('emits wrapping help bullets, 180ms drawer/accordion motion, and input-only chat hint', async () => {
    const css = buildDesignSystemCss();
    assert.match(css, /sov-help-wiki-bullet/);
    assert.match(css, /white-space:normal/);
    assert.doesNotMatch(css, /\.sov-help-wiki-bullet\{[^}]*text-overflow:\s*ellipsis/);
    assert.doesNotMatch(css, /\.sov-help-wiki-bullet\{[^}]*white-space:\s*nowrap/);
    assert.match(css, /transition: transform 180ms ease-out/);
    assert.match(css, /grid-template-rows 180ms ease-out/);
    assert.match(css, /\.sov-btn\[hidden\] \{ display: none; \}/);
    const js = buildClientAppJs();
    assert.doesNotThrow(() => new Script(js));
    assert.match(js, /sov-drawer-visible/);
    assert.match(js, /fillHelpWikiCard/);
    assert.match(js, /dedupeMetricReply/);
    assert.match(js, /ingestion-show-all/);
    assert.match(js, /new on last scan/);
    assert.match(js, /skipped/);

    const workDir = tempDir();
    const dataDir = tempDir();
    const srv = await startSaUiServer({ dir: workDir, dataDir, port: 0 });
    try {
      await acceptAndSetup(srv.url, srv.csrfToken, 'Acme Test Consulting LLC');
      const home = await (await fetch(`${srv.url}/`)).text();
      assert.match(home, /placeholder="e.g. Show net income or list modules"/);
      assert.match(home, /id="sov-ai-chat-history"[\s\S]*id="sov-ai-chat-input"/);
      assert.equal((home.match(/e\.g\. Show net income or list modules/g) ?? []).length, 1);
      assert.match(home, /data-action="toggle-byok"/);
    } finally {
      await srv.close();
    }
  });

  it('shows filename and year, paginates past 15 rows, and counts skipped media', async () => {
    assert.equal(shouldSkipIngestionPath('clip.mkv'), true);
    assert.equal(extractTaxYearFromText('Invoice date 2025-03-01'), 2025);
    assert.equal(resolveDocumentTaxYear('receipt.txt', 'Tax year 2026'), 2026);

    const dataDir = tempDir();
    const srcDir = tempDir();
    mkdirSync(join(srcDir, 'inbox'), { recursive: true });
    writeFileSync(join(srcDir, 'clip.mp4'), 'not-a-real-video');
    writeFileSync(join(srcDir, 'clip.mkv'), 'not-a-real-video');
    writeFileSync(join(srcDir, 'notes-2025.txt'), 'Tax year 2025 invoice\n');
    writeFileSync(join(srcDir, 'plain-receipt.txt'), 'Paid on 2026-04-02 for shop supplies\n');
    for (let i = 0; i < 16; i += 1) {
      writeFileSync(join(srcDir, 'inbox', `doc-${String(i).padStart(2, '0')}.txt`), `legacy document ${String(i)}\n`);
    }
    const summary = await runWholeFolderIngestion({ dataDir, sourceDir: srcDir, defaultClient: 'Acme Test Consulting LLC' });
    assert.equal(summary.skippedMedia, 2);
    const indexed = readIngestedIndex(dataDir);
    assert.ok(indexed.length > 15);
    assert.equal(indexed.find((row) => row.logicalPath === 'notes-2025.txt')?.taxYear, 2025);
    assert.equal(indexed.find((row) => row.logicalPath === 'plain-receipt.txt')?.taxYear, 2026);

    const workDir = tempDir();
    const srv = await startSaUiServer({ dir: workDir, dataDir, port: 0 });
    try {
      await acceptAndSetup(srv.url, srv.csrfToken, 'Acme Test Consulting LLC');
      const page = await (await fetch(`${srv.url}/ingestion`)).text();
      assert.match(page, /<th>Filename<\/th><th>Category<\/th><th>Year<\/th>/);
      assert.match(page, /notes-2025\.txt/);
      assert.match(page, />2025</);
      assert.match(page, />2026</);
      assert.match(page, /data-testid="ingestion-year">—</);
      assert.match(page, /Show all \(\d+\)/);
      assert.match(page, /indexed documents \(\d+ new on last scan, 2 skipped\)/);
      assert.match(page, /years: 2026, 2025/);
      assert.doesNotMatch(page, /years: none/);
      assert.doesNotMatch(page, /Ingested 0 docs/);
      assert.match(page, /data-ingest-row="15"[^>]*hidden/);
    } finally {
      await srv.close();
    }
  });
});
