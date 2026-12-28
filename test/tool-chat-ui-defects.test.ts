import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { Script } from 'node:vm';
import { Books } from '../src/core/index.ts';
import { applyCoaTemplate } from '../src/templates/coa-templates.ts';
import { buildDefaultEnabledMap, loadModuleRegistryState } from '../src/modules/registry.ts';
import { runDeterministicToolChat } from '../src/suite/ai-settings.ts';
import {
  answerBooksChat,
  formatCashBalanceReply,
  formatNetIncomeReply,
  formatPendingReply,
} from '../src/suite/tool-chat.ts';
import { buildClientAppJs } from '../src/ui/client-app.ts';
import { startSaUiServer } from '../src/ui/server.ts';
import { tempDir } from './helpers.ts';
import { join } from 'node:path';
import { writeFileSync } from 'node:fs';

function booksWithCash(): { books: Books; path: string; dataDir: string } {
  const dir = tempDir();
  const path = join(dir, 'books.sqlite');
  const books = Books.create(path, { name: 'Chat Co (SYNTHETIC)' });
  books.addActor({ handle: 'alex', kind: 'human', displayName: 'Alex Test' });
  applyCoaTemplate(books, 'sole-prop-schedule-c', 'alex');
  const file = join(dir, 'src.csv');
  writeFileSync(file, 'seed\n');
  const src = books.addSource({ path: file }, 'alex').displayNo;
  books.propose({
    date: '2026-03-01',
    memo: 'Opening owner capital deposit',
    lines: [{ account: '1000', amountCents: 1_000_000n }, { account: '3000', amountCents: -1_000_000n }],
    cites: [{ source: src }],
  }, 'alex');
  return { books, path, dataDir: dir };
}

describe('deterministic assistant chat and UI defect fixes', () => {
  it('enables the AI assistant module by default for a fresh workspace', () => {
    assert.equal(buildDefaultEnabledMap()['ai-assistant'], true);
    const state = loadModuleRegistryState(tempDir());
    assert.equal(state.enabled['ai-assistant'], true);
  });

  it('answers cash, trial balance, balance sheet, pending, and net income with open-proposal notes', () => {
    const { books, path, dataDir } = booksWithCash();
    try {
      const cash = formatCashBalanceReply(books);
      assert.match(cash, /Cash balance:/);
      assert.match(cash, /open proposal/);
      const pending = formatPendingReply(books);
      assert.match(pending, /pending\/unapproved/);
      const income = formatNetIncomeReply(books);
      assert.match(income, /Posted Net Income:/);
      assert.match(income, /open proposal/);
      assert.equal(answerBooksChat('what is my cash balance?', books)?.toolCalled, 'reports.cashBalance');
      assert.equal(answerBooksChat('trial balance', books)?.toolCalled, 'reports.trialBalance');
      assert.equal(answerBooksChat('balance sheet', books)?.toolCalled, 'reports.balanceSheet');
      assert.equal(answerBooksChat('show pending', books)?.toolCalled, 'proposals.pending');
      const chat = runDeterministicToolChat('what is my cash balance?', { dataDir, activeBooksPath: path });
      assert.match(chat.reply, /Cash balance:/);
      const ni = runDeterministicToolChat('show net income', { dataDir, activeBooksPath: path });
      assert.match(ni.reply, /Posted Net Income:/);
      assert.match(ni.reply, /awaiting approval/);
    } finally {
      books.close();
    }
  });

  it('renders Send, chat history, setup template defaults, trial balance, and CSP-safe printer preview', async () => {
    const workDir = tempDir();
    const dataDir = tempDir();
    const srv = await startSaUiServer({ dir: workDir, dataDir, port: 0 });
    try {
      await fetch(`${srv.url}/api/terms/accept`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Sovereign-CSRF': srv.csrfToken },
        body: JSON.stringify({ accepted: true, acceptedBy: 'Owner' }),
      });
      const setup = await (await fetch(`${srv.url}/setup`)).text();
      assert.match(setup, /data-testid="setup-template"/);
      assert.match(setup, /sole-prop-schedule-c" selected/);
      const home = await (await fetch(`${srv.url}/`)).text();
      assert.match(home, /data-testid="btn-ai-drawer"/);
      assert.match(home, />Send</);
      assert.match(home, /ai-chat-history/);
      assert.doesNotMatch(home, /data-action="ai-chat-send">Run</);
      await fetch(`${srv.url}/api/setup`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Sovereign-CSRF': srv.csrfToken },
        body: JSON.stringify({ tier: 'business', name: 'UI Co', templateId: 'sole-prop-schedule-c' }),
      });
      const reports = await (await fetch(`${srv.url}/reports`)).text();
      assert.match(reports, /Trial Balance/);
      const settings = await (await fetch(`${srv.url}/settings`)).text();
      assert.doesNotMatch(settings, /style="/);
      assert.doesNotMatch(settings, /height="auto"/);
      const js = buildClientAppJs();
      assert.doesNotThrow(() => new Script(js));
      assert.match(js, /ai-chat-history/);
      assert.match(js, /window.location.reload/);
      assert.match(js, /templateForTier/);
      assert.match(js, /proposal-category/);
    } finally {
      await srv.close();
    }
  });
});
