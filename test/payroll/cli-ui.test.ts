import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { main, type Io } from '../../src/cli/main.ts';
import { Books } from '../../src/core/books.ts';
import { renderSovereignEmblemSvg } from '../../src/ui/design-system/index.ts';
import { renderPayrollCard } from '../../src/ui/screens/payroll-card.ts';
import { startSaUiServer } from '../../src/ui/server.ts';

function captureIo(): { io: Io; out: string[]; err: string[] } {
  const out: string[] = [];
  const err: string[] = [];
  return {
    out,
    err,
    io: {
      out: (t) => out.push(t),
      err: (t) => err.push(t),
      interactive: false,
      prompt: () => Promise.resolve(''),
    },
  };
}

describe('Tranche 4B CLI, sa ui API, Debug Log & 4-Pointed Crown', () => {
  it('runs sa payroll and sa migrate commands end-to-end with --json and text output', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'sa-pm-cli-'));
    const booksPath = join(dir, 'books.sqlite');
    const books = Books.create(booksPath, { name: 'CLI Test Co' });
    books.addActor({ handle: 'owner', kind: 'human', displayName: 'Owner' });
    books.close();

    try {
      const c1 = captureIo();
      assert.equal(await main(['payroll', 'add-worker', 'E1', '--books', booksPath, '--name', 'Dana Dev', '--kind', 'w2', '--pay-type', 'salary', '--rate', '10400000', '--tin-last4', '5678', '--json'], c1.io), 0);
      assert.equal(JSON.parse(c1.out.join('')).workerId, 'E1');

      const c2 = captureIo();
      assert.equal(await main(['payroll', 'list-workers', '--books', booksPath], c2.io), 0);
      assert.ok(c2.out.join('').includes('Dana Dev'));

      const c3 = captureIo();
      assert.equal(await main(['payroll', 'run', '--books', booksPath, '--date', '2026-03-15', '--idempotency-key', 'cli-run-1', '--json'], c3.io), 0);
      const runId = JSON.parse(c3.out.join('')).run.runId as string;

      const c4 = captureIo();
      assert.equal(await main(['payroll', 'post', runId, '--books', booksPath, '--as', 'owner', '--json'], c4.io), 0);
      assert.equal(JSON.parse(c4.out.join('')).alreadyPosted, false);

      const c5 = captureIo();
      assert.equal(await main(['payroll', 'stub', runId, '--worker', 'E1', '--books', booksPath, '--format', 'md'], c5.io), 0);
      assert.ok(c5.out.join('').includes('Dana Dev'));

      const c6 = captureIo();
      assert.equal(await main(['payroll', 'worksheet', '941', '--books', booksPath, '--tax-year', '2026', '--quarter', '1'], c6.io), 0);
      assert.equal(JSON.parse(c6.out.join('')).worksheetType, 'form-941');

      const c6b = captureIo();
      assert.equal(await main(['payroll', 'worksheet', '940', '--books', booksPath, '--tax-year', '2026'], c6b.io), 0);
      assert.equal(JSON.parse(c6b.out.join('')).worksheetType, 'form-940');

      const c6c = captureIo();
      assert.equal(await main(['payroll', 'worksheet', 'w2', '--books', booksPath, '--tax-year', '2026'], c6c.io), 0);
      assert.equal(JSON.parse(c6c.out.join('')).worksheetType, 'form-w2');

      const c6d = captureIo();
      assert.equal(await main(['payroll', 'worksheet', '1099', '--books', booksPath, '--tax-year', '2026'], c6d.io), 0);
      assert.equal(JSON.parse(c6d.out.join('')).worksheetType, 'form-1099-nec');

      const tbPath = join(dir, 'tb.csv');
      writeFileSync(tbPath, 'code,name,type,debit,credit\n1000,Checking,asset,5000.00,0\n3000,Equity,equity,0,5000.00\n', 'utf8');

      const c7 = captureIo();
      assert.equal(await main(['migrate', 'preview', tbPath, '--source', 'trial-balance', '--books', booksPath, '--json'], c7.io), 0);
      assert.equal(JSON.parse(c7.out.join('')).balanced, true);

      const c8 = captureIo();
      assert.equal(await main(['migrate', 'import', tbPath, '--source', 'trial-balance', '--books', booksPath, '--as', 'owner', '--json'], c8.io), 0);
      assert.equal(JSON.parse(c8.out.join('')).trialBalanceVerified, true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('serves payroll & migrations API routes, renders UI cards, logs --debug-log, and renders the 4-pointed crown', async () => {
    const svg = renderSovereignEmblemSvg(32);
    const circleCount = (svg.match(/<circle /g) ?? []).length;
    assert.equal(circleCount, 7, '4-pointed crown must have 4 point orbs + 3 base-band dots');
    assert.ok(svg.includes('#13131A') && svg.includes('#3B2667') && svg.includes('#C9A24B') && svg.includes('#D4AF37'));

    const dir = mkdtempSync(join(tmpdir(), 'sa-pm-ui-'));
    const booksPath = join(dir, 'books.sqlite');
    const debugLogPath = join(dir, 'debug.jsonl');
    const books = Books.create(booksPath, { name: 'UI Payroll Co' });
    books.addActor({ handle: 'owner', kind: 'human', displayName: 'Owner' });
    books.close();

    const server = await startSaUiServer({ booksPath, port: 0, dir, debugLogPath });
    try {
      const firmHtml = await (await fetch(server.url + '/firm')).text();
      assert.ok(firmHtml.includes('data-testid="payroll-card"'));
      assert.ok(firmHtml.includes('data-testid="migrations-card"'));

      const post = async (path: string, body: unknown): Promise<{ status: number; data: Record<string, unknown> }> => {
        const res = await fetch(server.url + path, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'X-Sovereign-CSRF': server.csrfToken },
          body: JSON.stringify(body),
        });
        return { status: res.status, data: (await res.json()) as Record<string, unknown> };
      };

      const sumRes = await fetch(server.url + '/api/payroll/summary');
      assert.equal(sumRes.status, 200);

      const wRes = await post('/api/payroll/worker', { workerId: 'U1', name: 'Pat UI', kind: 'w2', payType: 'salary', payRateCents: '7800000' });
      assert.equal(wRes.status, 201);

      const rRes = await post('/api/payroll/run', { idempotencyKey: 'ui-k1', payDate: '2026-02-15', periodStart: '2026-02-01', periodEnd: '2026-02-14', taxYear: 2026 });
      assert.equal(rRes.status, 201);
      const runId = (rRes.data['run'] as Record<string, unknown>)['runId'] as string;

      const pRes = await post('/api/payroll/post', { runId });
      assert.equal(pRes.status, 200);

      const stubRes = await fetch(server.url + '/api/payroll/stub?runId=' + runId + '&workerId=U1&format=html');
      assert.equal(stubRes.status, 200);

      const wsRes = await fetch(server.url + '/api/payroll/worksheet?type=941&year=2026&quarter=1');
      assert.equal(wsRes.status, 200);
      assert.ok(renderPayrollCard(null).includes('Open or create your books'));
      const stubMd = await fetch(server.url + '/api/payroll/stub?runId=' + runId + '&workerId=U1&format=md');
      assert.equal(stubMd.status, 200);
      const stubJson = await fetch(server.url + '/api/payroll/stub?runId=' + runId + '&workerId=U1');
      assert.equal(stubJson.status, 200);
      const ws940 = await fetch(server.url + '/api/payroll/worksheet?type=940&year=2026');
      assert.equal(ws940.status, 200);
      const wsW2 = await fetch(server.url + '/api/payroll/worksheet?type=w2&year=2026');
      assert.equal(wsW2.status, 200);
      const ws1099 = await fetch(server.url + '/api/payroll/worksheet?type=1099&year=2025');
      assert.equal(ws1099.status, 200);
      const wsBad = await fetch(server.url + '/api/payroll/worksheet?type=invalid');
      assert.equal(wsBad.status, 400);
      const badMig = await post('/api/migrations/preview', { source: 'unknown', content: '' });
      assert.equal(badMig.status, 400);
      // Re-render /firm now that workers & posted runs exist (covers populated payroll-card rows)
      const firmHtml2 = await (await fetch(server.url + '/firm')).text();
      assert.ok(firmHtml2.includes('Pat UI'));
      assert.ok(firmHtml2.includes('Posted as Entry #'));
      // Explicit lines in POST /api/payroll/run
      const rRes2 = await post('/api/payroll/run', { idempotencyKey: 'ui-k2', payDate: '2026-03-01', lines: [{ workerId: 'U1', bonusCents: '5000' }] });
      assert.equal(rRes2.status, 201);


      const tbCsv = 'code,name,type,debit,credit\n1000,Checking,asset,2000.00,0\n3000,Equity,equity,0,2000.00\n';
      const prevRes = await post('/api/migrations/preview', { source: 'trial-balance', content: tbCsv });
      assert.equal(prevRes.status, 200);
      const impRes = await post('/api/migrations/import', { source: 'trial-balance', content: tbCsv });
      assert.equal(impRes.status, 201);

      // Exercise 400 error branches with active books loaded (covers sendError & unposted payroll-card)
      const badW = await post('/api/payroll/worker', { workerId: '', name: '' });
      assert.equal(badW.status, 400);
      const badRun = await post('/api/payroll/run', { idempotencyKey: 'bad-r', lines: [{ workerId: 'MISSING' }] });
      assert.equal(badRun.status, 400);
      const badPost = await post('/api/payroll/post', { runId: 'no-such-run' });
      assert.equal(badPost.status, 400);
      assert.equal((await fetch(server.url + '/api/payroll/stub?runId=no&workerId=no')).status, 400);
      const badMigContent = await post('/api/migrations/preview', { source: 'trial-balance', content: 'bad' });
      assert.equal(badMigContent.status, 400);
      // Unposted run rendered in payroll-card
      const firmUnposted = await (await fetch(server.url + '/firm')).text();
      assert.ok(firmUnposted.includes('Not posted yet'));
      const logText = readFileSync(debugLogPath, 'utf8');
      assert.ok(logText.includes('/api/payroll/worker'));
      assert.ok(logText.includes('/api/migrations/import'));
    } finally {
      await server.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
  it('covers CLI text modes, usage errors, and UI API no-books / error branches', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'sa-pm-err-'));
    const booksPath = join(dir, 'books.sqlite');
    const books = Books.create(booksPath, { name: 'Err Test Co' });
    books.addActor({ handle: 'owner', kind: 'human', displayName: 'Owner' });
    books.close();

    try {
      // Empty list-workers text mode
      const empty = captureIo();
      assert.equal(await main(['payroll', 'list-workers', '--books', booksPath], empty.io), 0);
      assert.ok(empty.out.join('').includes('No payroll workers'));

      // Text-mode add-worker, run, post (twice), stub html, and migrate preview/import
      const a1 = captureIo();
      assert.equal(await main(['payroll', 'add-worker', 'T1', '--books', booksPath, '--name', 'Text User', '--kind', '1099', '--pay-type', 'flat', '--rate', '50000', '--w9'], a1.io), 0);
      assert.ok(a1.out.join('').includes('Saved 1099'));

      const r1 = captureIo();
      assert.equal(await main(['payroll', 'run', '--books', booksPath, '--date', '2026-04-01', '--idempotency-key', 'txt-1'], r1.io), 0);
      assert.ok(r1.out.join('').includes('created'));
      const r1Dup = captureIo();
      assert.equal(await main(['payroll', 'run', '--books', booksPath, '--date', '2026-04-01', '--idempotency-key', 'txt-1'], r1Dup.io), 0);
      assert.ok(r1Dup.out.join('').includes('existing idempotent'));

      const r1RunId = (r1.out.join('').match(/pr-[a-f0-9-]+/) ?? [''])[0];
      const p1 = captureIo();
      assert.equal(await main(['payroll', 'post', r1RunId, '--books', booksPath], p1.io), 0);
      assert.ok(p1.out.join('').includes('Posted pay run'));
      const p2 = captureIo();
      assert.equal(await main(['payroll', 'post', r1RunId, '--books', booksPath], p2.io), 0);
      assert.ok(p2.out.join('').includes('already posted'));
      const stHtml = captureIo();
      assert.equal(await main(['payroll', 'stub', r1RunId, '--worker', 'T1', '--books', booksPath, '--format', 'html'], stHtml.io), 0);
      assert.ok(stHtml.out.join('').includes('<!doctype html>'));
      const stJson = captureIo();
      assert.equal(await main(['payroll', 'stub', r1RunId, '--worker', 'T1', '--books', booksPath, '--json'], stJson.io), 0);
      assert.equal(JSON.parse(stJson.out.join('')).worker.workerId, 'T1');
      const tb2 = join(dir, 'tb2.csv');
      writeFileSync(tb2, 'code,name,type,debit,credit\n1000,Cash,asset,100.00,0\n3000,Equity,equity,0,100.00\n', 'utf8');
      const mp = captureIo();
      assert.equal(await main(['migrate', 'preview', tb2, '--source', 'trial-balance', '--books', booksPath], mp.io), 0);
      assert.ok(mp.out.join('').includes('Preview (trial-balance)'));
      const mi = captureIo();
      assert.equal(await main(['migrate', 'import', tb2, '--source', 'trial-balance', '--books', booksPath], mi.io), 0);
      assert.ok(mi.out.join('').includes('Migrated (trial-balance)'));
      assert.equal(await main(['migrate', 'preview', tb2, '--source', 'bad-src', '--books', booksPath], captureIo().io), 2);
      assert.equal(await main(['payroll', 'run', '--books', booksPath, '--tax-year', '2020'], captureIo().io), 2);
      assert.equal(await main(['payroll', 'add-worker', 'E2', '--books', booksPath, '--name', 'BadNum', '--rate', '100', '--state-rate-bps', 'abc'], captureIo().io), 2);
      // Usage error branches
      assert.equal(await main(['payroll', 'add-worker', '--books', booksPath], captureIo().io), 2);
      assert.equal(await main(['payroll', 'post', '--books', booksPath], captureIo().io), 2);
      assert.equal(await main(['payroll', 'worksheet', 'bad', '--books', booksPath], captureIo().io), 2);
      assert.equal(await main(['migrate', 'preview', '--books', booksPath], captureIo().io), 2);

      // UI server with no active books -> 400 across payroll & migration routes
      const noBooksDir = mkdtempSync(join(tmpdir(), 'sa-pm-nb-'));
      const srv = await startSaUiServer({ dir: noBooksDir, port: 0 });
      try {
        const hdr = { 'Content-Type': 'application/json', 'X-Sovereign-CSRF': srv.csrfToken };
        assert.equal((await fetch(srv.url + '/api/payroll/summary')).status, 400);
        assert.equal((await fetch(srv.url + '/api/payroll/worker', { method: 'POST', headers: hdr, body: '{}' })).status, 400);
        assert.equal((await fetch(srv.url + '/api/payroll/run', { method: 'POST', headers: hdr, body: '{}' })).status, 400);
        assert.equal((await fetch(srv.url + '/api/payroll/post', { method: 'POST', headers: hdr, body: '{}' })).status, 400);
        assert.equal((await fetch(srv.url + '/api/payroll/stub?runId=x&workerId=y')).status, 400);
        assert.equal((await fetch(srv.url + '/api/payroll/worksheet?type=941')).status, 400);
        assert.equal((await fetch(srv.url + '/api/migrations/preview', { method: 'POST', headers: hdr, body: '{}' })).status, 400);
      } finally {
        await srv.close();
        rmSync(noBooksDir, { recursive: true, force: true });
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
