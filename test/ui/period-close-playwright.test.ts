import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { Books } from '../../src/core/index.ts';
import { startSaUiServer } from '../../src/ui/index.ts';

const ARTIFACT_DIR = '/opt/cursor/artifacts';
const dirs: string[] = [];

interface PlaywrightPage {
  goto(url: string, opts?: { waitUntil?: string }): Promise<unknown>;
  locator(selector: string): {
    waitFor(): Promise<unknown>;
    count(): Promise<number>;
    click(): Promise<unknown>;
    fill(value: string): Promise<unknown>;
    check(): Promise<unknown>;
  };
  waitForLoadState(state: string): Promise<unknown>;
  waitForURL(url: string): Promise<unknown>;
  screenshot(opts: { path: string; fullPage?: boolean }): Promise<unknown>;
  evaluate(fn: string): Promise<unknown>;
}

interface PlaywrightBrowser {
  newPage(opts: { viewport: { width: number; height: number } }): Promise<PlaywrightPage>;
  close(): Promise<unknown>;
}

interface PlaywrightModule {
  chromium: {
    launch(opts: { headless: boolean; executablePath?: string }): Promise<PlaywrightBrowser>;
  };
}

afterEach(() => {
  while (dirs.length > 0) {
    const d = dirs.pop();
    if (d !== undefined) rmSync(d, { recursive: true, force: true });
  }
});

async function loadPlaywright(): Promise<PlaywrightModule | null> {
  try {
    const moduleName = 'playwright';
    return await import(moduleName) as PlaywrightModule;
  } catch {
    return null;
  }
}

describe('Period Close Playwright screenshots', () => {
  it('captures open, exception, and locked Period Close screens in a real browser', async (t) => {
    const playwright = await loadPlaywright();
    if (playwright === null) {
      t.skip('Playwright is not installed in this environment');
      return;
    }
    mkdirSync(ARTIFACT_DIR, { recursive: true });
    const dir = mkdtempSync(join(tmpdir(), 'sa-period-close-pw-'));
    dirs.push(dir);
    const srv = await startSaUiServer({ dir, port: 0 });
    const browser = await playwright.chromium.launch({
      headless: true,
      executablePath: process.env['CHROME_PATH'] ?? '/usr/local/bin/google-chrome',
    });
    try {
      const page = await browser.newPage({ viewport: { width: 1360, height: 860 } });
      await page.goto(srv.url, { waitUntil: 'load' });
      const terms = page.locator('[data-testid="terms-accept-checkbox"]');
      if (await terms.count()) {
        await terms.check();
        await page.locator('[data-testid="btn-accept-terms"]').click();
        await page.waitForURL(`${srv.url}/`);
      }
      await page.locator('[data-testid="btn-new-books"]').click();
      await page.locator('[data-testid="setup-name"]').waitFor();
      await page.locator('[data-testid="setup-name"]').fill('Playwright Close Co');
      await page.locator('[data-testid="setup-submit"]').click();
      await page.waitForURL('**/');
      await page.goto(`${srv.url}/period-close`, { waitUntil: 'load' });
      await page.locator('[data-testid="period-close-screen"]').waitFor();
      assert.equal(await page.locator('[data-lock-state="open"]').count(), 1);
      await page.screenshot({ path: join(ARTIFACT_DIR, 'period-close-open.png'), fullPage: true });

      const booksPath = srv.session.activeBooksPath;
      assert.ok(booksPath);
      const books = Books.open(booksPath);
      try {
        books.addActor({ handle: 'bot', kind: 'agent', displayName: 'Helper' }, 'owner');
        const file = join(dir, 'late.csv');
        writeFileSync(file, 'date,description,amount\n2025-12-31,Late rent,-250.00\n');
        const src = books.addSource({ path: file }, 'owner').displayNo;
        const proposed = books.propose({
          date: '2025-12-31',
          memo: 'Late December rent',
          confirmBackdate: true,
          lines: [{ account: '6100', amountCents: 25_000n }, { account: '1000', amountCents: -25_000n }],
          cites: [{ source: src }],
        }, 'bot');
        const ref = `proposal:${String(proposed.id)}`;
        books.sign({ subject: ref, role: 'approver', statement: 'ok', contentHash: books.subject(ref).contentHash }, 'owner');
        books.post(proposed.id, 'owner');
      } finally {
        books.close();
      }

      await page.goto(`${srv.url}/period-close?through=2025-12-31`, { waitUntil: 'load' });
      await page.locator('[data-testid="period-close-late-table"]').waitFor();
      await page.evaluate('document.querySelector("[data-testid=\\"period-close-late-table\\"]")?.scrollIntoView({ block: "center" })');
      await page.screenshot({ path: join(ARTIFACT_DIR, 'period-close-exceptions.png'), fullPage: true });

      await page.locator('[data-testid="period-close-ack"]').check();
      await page.locator('[data-testid="period-close-lock-reason"]').fill('Year-end close after exception review');
      await page.locator('[data-testid="btn-period-lock"]').click();
      await page.locator('[data-lock-state="locked"]').waitFor();
      await page.evaluate('document.querySelector("[data-testid=\\"period-close-screen\\"]")?.scrollIntoView({ block: "start" })');
      await page.screenshot({ path: join(ARTIFACT_DIR, 'period-close-locked.png'), fullPage: true });
      await page.evaluate('document.querySelector("[data-testid=\\"period-close-history\\"]")?.scrollIntoView({ block: "center" })');
      await page.screenshot({ path: join(ARTIFACT_DIR, 'period-close-locked-audit.png'), fullPage: true });
    } finally {
      await browser.close();
      await srv.close();
    }
  });
});
