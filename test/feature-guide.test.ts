import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { Script } from 'node:vm';
import {
  buildFeatureGuideSteps,
  loadFeatureGuideState,
  markFeatureGuideFlag,
  noteFeatureGuideVisit,
  renderFeatureGuideCard,
} from '../src/ui/feature-guide.ts';
import { answerBooksChat } from '../src/suite/tool-chat.ts';
import { buildClientAppJs } from '../src/ui/client-app.ts';
import { startSaUiServer } from '../src/ui/server.ts';
import { Books } from '../src/core/index.ts';
import { applyCoaTemplate } from '../src/templates/coa-templates.ts';
import { tempDir } from './helpers.ts';
import { join } from 'node:path';
import { writeFileSync } from 'node:fs';

describe('first-run feature guide', () => {
  it('starts undismissed, records visits, and auto-checks imported and approved books', () => {
    const dataDir = tempDir();
    assert.equal(loadFeatureGuideState(dataDir).dismissed, false);
    noteFeatureGuideVisit(dataDir, 'reports');
    noteFeatureGuideVisit(dataDir, 'home');
    assert.equal(loadFeatureGuideState(dataDir).visitedReports, true);
    const booksDir = tempDir();
    const path = join(booksDir, 'books.sqlite');
    const books = Books.create(path, { name: 'Guide Co (SYNTHETIC)' });
    try {
      books.addActor({ handle: 'alex', kind: 'human', displayName: 'Alex Test' });
      applyCoaTemplate(books, 'sole-prop-schedule-c', 'alex');
      const src = books.addSource({ path: writeTemp(booksDir), }, 'alex').displayNo;
      const prop = books.propose({
        date: '2026-03-01',
        memo: 'Owner cash in',
        lines: [{ account: '1000', amountCents: 100n }, { account: '3000', amountCents: -100n }],
        cites: [{ source: src }],
      }, 'alex');
      const subj = books.subject(`proposal:${String(prop.id)}`);
      books.sign({ subject: subj.ref, role: 'approver', statement: 'ok', contentHash: subj.contentHash }, 'alex');
      books.post(prop.id, 'alex');
    } finally {
      books.close();
    }
    const steps = buildFeatureGuideSteps(dataDir, path);
    assert.equal(steps.length, 7);
    assert.equal(steps.find((s) => s.id === 'import')?.done, true);
    assert.equal(steps.find((s) => s.id === 'approve')?.done, true);
    assert.equal(steps.find((s) => s.id === 'reports')?.done, true);
    markFeatureGuideFlag(dataDir, 'askedAssistant', true);
    markFeatureGuideFlag(dataDir, 'visitedReconcile', true);
    markFeatureGuideFlag(dataDir, 'visitedModules', true);
    markFeatureGuideFlag(dataDir, 'dismissed', true);
    assert.equal(renderFeatureGuideCard(dataDir, path), '');
    assert.equal(buildFeatureGuideSteps(dataDir, null).find((s) => s.id === 'import')?.done, false);
    writeFileSync(join(dataDir, '.sovereign', 'feature-guide.json'), '{"dismissed":"nope"}\n');
    assert.equal(loadFeatureGuideState(dataDir).dismissed, false);
  });

  it('answers the starter review prompt and serves the Home checklist with Guide and starter buttons', async () => {
    const booksDir = tempDir();
    const path = join(booksDir, 'books.sqlite');
    const books = Books.create(path, { name: 'Guide Chat (SYNTHETIC)' });
    try {
      books.addActor({ handle: 'alex', kind: 'human', displayName: 'Alex Test' });
      applyCoaTemplate(books, 'sole-prop-schedule-c', 'alex');
      assert.equal(answerBooksChat('What needs my review?', books)?.toolCalled, 'proposals.pending');
    } finally {
      books.close();
    }

    const workDir = tempDir();
    const dataDir = tempDir();
    const srv = await startSaUiServer({ dir: workDir, dataDir, port: 0 });
    const headers = { 'Content-Type': 'application/json', 'X-Sovereign-CSRF': srv.csrfToken };
    try {
      await fetch(`${srv.url}/api/terms/accept`, {
        method: 'POST', headers, body: JSON.stringify({ accepted: true, acceptedBy: 'Owner' }),
      });
      await fetch(`${srv.url}/api/setup`, {
        method: 'POST', headers,
        body: JSON.stringify({ tier: 'business', name: 'Guide UI Co', templateId: 'sole-prop-schedule-c' }),
      });
      const home = await (await fetch(`${srv.url}/`)).text();
      assert.match(home, /What Sovereign Can Do/);
      assert.match(home, /data-testid="btn-guide-features"/);
      assert.match(home, /Bring in your bank and receipts/);
      assert.match(home, /Scan a folder on your computer/);
      assert.match(home, /Review and approve transactions/);
      assert.match(home, /Ask the built-in Assistant/);
      assert.match(home, /Match the bank and close the month/);
      assert.match(home, /Run reports and export to Excel/);
      assert.match(home, /See modules and optional AI/);
      assert.match(home, /What is my cash balance\?/);
      assert.match(home, /Show net income/);
      assert.match(home, /What needs my review\?/);
      const reports = await (await fetch(`${srv.url}/reports`)).text();
      assert.match(reports, /Trial Balance/);
      const homeAfter = await (await fetch(`${srv.url}/`)).text();
      assert.match(homeAfter, /guide-step-reports[\s\S]*Done/);
      const guideGet = await fetch(`${srv.url}/api/guide`);
      assert.equal(guideGet.status, 200);
      const badGuide = await fetch(`${srv.url}/api/guide`, { method: 'POST', headers, body: '{' });
      assert.equal(badGuide.status, 400);
      const putGuide = await fetch(`${srv.url}/api/guide`, { method: 'PUT', headers, body: '{}' });
      assert.equal(putGuide.status, 404);
      const hide = await fetch(`${srv.url}/api/guide`, {
        method: 'POST', headers, body: JSON.stringify({ dismissed: true }),
      });
      assert.equal(hide.status, 200);
      const hidden = await (await fetch(`${srv.url}/`)).text();
      assert.doesNotMatch(hidden, /What Sovereign Can Do/);
      assert.match(hidden, /data-testid="btn-guide-features"/);
      const reopen = await fetch(`${srv.url}/api/guide`, {
        method: 'POST', headers, body: JSON.stringify({ dismissed: false }),
      });
      assert.equal(reopen.status, 200);
      const shown = await (await fetch(`${srv.url}/`)).text();
      assert.match(shown, /What Sovereign Can Do/);
      await fetch(`${srv.url}/api/ai/chat`, {
        method: 'POST', headers, body: JSON.stringify({ prompt: 'What is my cash balance?' }),
      });
      const afterAsk = await (await fetch(`${srv.url}/`)).text();
      assert.match(afterAsk, /guide-step-assistant[\s\S]*Done/);
      const js = buildClientAppJs();
      assert.doesNotThrow(() => new Script(js));
      assert.match(js, /guide-reopen/);
      assert.match(js, /ai-starter-prompt/);
    } finally {
      await srv.close();
    }
  });
});

function writeTemp(dir: string): string {
  const path = join(dir, 'src.csv');
  writeFileSync(path, 'seed\n');
  return path;
}
