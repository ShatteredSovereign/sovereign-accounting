import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { Script } from 'node:vm';
import { uiNoBooksCommand } from '../../src/cli/uiCli.ts';
import { buildClientAppJs } from '../../src/ui/client-app.ts';
import { startSaUiServer } from '../../src/ui/server.ts';
import { writeZip } from '../../src/xlsx/zip.ts';

function makeTempDir(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

async function apiReq(
  baseUrl: string,
  csrf: string,
  method: string,
  path: string,
  body?: unknown,
): Promise<{ status: number; data: Record<string, unknown>; headers: Headers }> {
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers:
      method === 'GET'
        ? {}
        : { 'Content-Type': 'application/json', 'X-Sovereign-CSRF': csrf },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await res.text();
  let data: Record<string, unknown>;
  try {
    data = JSON.parse(text) as Record<string, unknown>;
  } catch {
    data = { raw: text };
  }
  return { status: res.status, data, headers: res.headers };
}

describe('Tranche 5 Platform UI Routes, APIs & CLI --data-dir', () => {
  it('generates syntactically valid browser JavaScript in buildClientAppJs()', () => {
    const js = buildClientAppJs();
    assert.ok(js.length > 1000);
    assert.doesNotThrow(() => new Script(js));
  });
  it('exercises Terms, Context Bus, Modules, Firm Server, Ingestion, AI Settings/Chat, Feedback & Attested Export', async () => {
    const workDir = makeTempDir('sov-ui-work-');
    const dataDir = makeTempDir('sov-ui-data-');
    const legacyDir = makeTempDir('sov-ui-legacy-');
    const updatesServer = createServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ latestTag: 'installer-v0.2.0', latestVersion: '0.2.0' }));
    });
    await new Promise<void>((resolve) => {
      updatesServer.listen(0, '127.0.0.1', () => resolve());
    });
    const updatesAddr = updatesServer.address();
    const updatesPort = updatesAddr !== null && typeof updatesAddr !== 'string' ? updatesAddr.port : 0;
    const prevUpdates = process.env['SOVEREIGN_UPDATES_URL'];
    const prevGithub = process.env['SOVEREIGN_GITHUB_RELEASES_URL'];
    process.env['SOVEREIGN_UPDATES_URL'] = `http://127.0.0.1:${String(updatesPort)}/latest`;
    process.env['SOVEREIGN_GITHUB_RELEASES_URL'] = `http://127.0.0.1:${String(updatesPort)}/releases`;
    try {
      mkdirSync(join(legacyDir, 'ClientCo', '2025'), { recursive: true });
      writeFileSync(join(legacyDir, 'ClientCo', '2025', '1040_return.txt'), 'tax return', 'utf8');
      writeFileSync(
        join(legacyDir, 'ClientCo', '2024.zip'),
        writeZip([{ name: '2024/bank.csv', data: Buffer.from('a,b\n1,2') }]),
      );

      const srv = await startSaUiServer({
        dir: workDir,
        dataDir,
        port: 0,
        env: process.env,
        platform: process.platform,
        nodeVersion: process.version,
      });
      try {
        // 1. Setup a company + verify Terms modal renders before acceptance
        const homeBefore = await (await fetch(`${srv.url}/`)).text();
        assert.ok(homeBefore.includes('data-testid="terms-modal"'));

        const badTerms = await apiReq(srv.url, srv.csrfToken, 'POST', '/api/terms/accept', { accepted: false });
        assert.equal(badTerms.status, 400);

        const okTerms = await apiReq(srv.url, srv.csrfToken, 'POST', '/api/terms/accept', {
          accepted: true,
          acceptedBy: 'Tyler Tolbert',
          firmName: 'Infinite Systems LLC',
        });
        assert.equal(okTerms.status, 200);
        const termsGet = await apiReq(srv.url, srv.csrfToken, 'GET', '/api/terms');
        assert.equal((termsGet.data['status'] as { accepted: boolean }).accepted, true);

        // 2. Guided setup + context bus tax year update
        const setup = await apiReq(srv.url, srv.csrfToken, 'POST', '/api/setup', {
          tier: 'firm',
          name: 'Alpha Co',
          templateId: 'sole-prop-schedule-c',
        });
        assert.equal(setup.status, 201);

        const ctxUpd = await apiReq(srv.url, srv.csrfToken, 'POST', '/api/context', { taxYear: 2025 });
        assert.equal(ctxUpd.status, 200);
        const ctxGet = await apiReq(srv.url, srv.csrfToken, 'GET', '/api/context');
        assert.equal((ctxGet.data['context'] as { taxYear: number }).taxYear, 2025);

        // 3. Modules toggle & /modules page
        const modPage = await (await fetch(`${srv.url}/modules`)).text();
        assert.ok(modPage.includes('sovereign.tax-prep.v1'));
        const toggleOff = await apiReq(srv.url, srv.csrfToken, 'POST', '/api/modules/toggle', { id: 'fixed-assets', enabled: false });
        assert.equal(toggleOff.status, 200);
        const toggleAiOn = await apiReq(srv.url, srv.csrfToken, 'POST', '/api/modules/toggle', { id: 'ai-assistant', enabled: true });
        assert.equal(toggleAiOn.status, 200);
        const modGet = await apiReq(srv.url, srv.csrfToken, 'GET', '/api/modules');
        assert.equal(modGet.status, 200);

        // 4. Firm Server upgrade, add seat, login/logout, work prepare/approve
        const fsPage1 = await (await fetch(`${srv.url}/firm-server`)).text();
        assert.ok(fsPage1.includes('btn-upgrade-firm-server'));

        const upg = await apiReq(srv.url, srv.csrfToken, 'POST', '/api/firm-server/upgrade', {
          firmName: 'Test CPA Firm',
          adminUsername: 'partner',
          adminPassword: 'StrongPassword123!',
        });
        assert.equal(upg.status, 201);

        const addSeat = await apiReq(srv.url, srv.csrfToken, 'POST', '/api/firm-server/seats', {
          username: 'reviewer1',
          password: 'ReviewerPassword123!',
          role: 'reviewer',
        });
        assert.equal(addSeat.status, 201);

        const prep = await apiReq(srv.url, srv.csrfToken, 'POST', '/api/firm-server/work/prepare', {
          workId: 'w-1',
          kind: 'tax-return',
          clientId: 'alpha-co',
        });
        assert.equal(prep.status, 200);
        // Self-approval blocked!
        const selfApp = await apiReq(srv.url, srv.csrfToken, 'POST', '/api/firm-server/work/approve', { workId: 'w-1' });
        assert.equal(selfApp.status, 400);

        // Logout & login as reviewer1 -> approval succeeds!
        await apiReq(srv.url, srv.csrfToken, 'POST', '/api/firm-server/logout', {});
        const revLogin = await apiReq(srv.url, srv.csrfToken, 'POST', '/api/firm-server/login', {
          username: 'reviewer1',
          password: 'ReviewerPassword123!',
        });
        assert.equal(revLogin.status, 200);
        const revApp = await apiReq(srv.url, srv.csrfToken, 'POST', '/api/firm-server/work/approve', { workId: 'w-1' });
        assert.equal(revApp.status, 200);
        const fsStatus = await apiReq(srv.url, srv.csrfToken, 'GET', '/api/firm-server/status');
        assert.equal(fsStatus.status, 200);
        const fsPage2 = await (await fetch(`${srv.url}/firm-server`)).text();
        assert.ok(fsPage2.includes('Append-Only Audit Log'));

        // 5. Storage mounts + Whole-Folder Legacy Ingestion
        const mnt = await apiReq(srv.url, srv.csrfToken, 'POST', '/api/ingestion/mounts', {
          label: 'Legacy Archive',
          rootPath: legacyDir,
        });
        assert.equal(mnt.status, 201);
        const ing = await apiReq(srv.url, srv.csrfToken, 'POST', '/api/ingestion/run', { sourceDir: legacyDir });
        assert.equal(ing.status, 200);
        assert.equal((ing.data['summary'] as { newlyIngested: number }).newlyIngested, 2);
        const ingPage = await (await fetch(`${srv.url}/ingestion`)).text();
        assert.ok(ingPage.includes('20-Year Streaming Whole-Folder Legacy Ingestion'));

        // 6. AI Settings, Deterministic Chat, Feedback Redaction & Attested Export
        const aiSave = await apiReq(srv.url, srv.csrfToken, 'POST', '/api/ai/settings', {
          provider: 'ollama',
          endpointUrl: 'http://127.0.0.1:11434',
          model: 'qwen2.5',
        });
        assert.equal(aiSave.status, 200);
        const chatRes = await apiReq(srv.url, srv.csrfToken, 'POST', '/api/ai/chat', { prompt: 'show ledger status' });
        assert.equal(chatRes.status, 200);

        const fbRes = await apiReq(srv.url, srv.csrfToken, 'POST', '/api/feedback/preview', {
          kind: 'bug',
          title: 'Issue in /home/alice/secret.sqlite with sk_test1234567890',
        });
        assert.equal(fbRes.status, 200);
        assert.equal(String(fbRes.data['redactedTitle']).includes('/home/alice'), false);
        assert.equal(String(fbRes.data['redactedTitle']).includes('sk_test1234567890'), false);
        assert.equal(fbRes.data['telemetrySent'], false);

        const attest = await apiReq(srv.url, srv.csrfToken, 'POST', '/api/exports/attest', {
          acknowledged: true,
          exportFormat: 'tax-handoff',
        });
        assert.equal(attest.status, 200);
        const exported = await apiReq(srv.url, srv.csrfToken, 'GET', '/api/export?format=tax-handoff');
        assert.equal(exported.status, 200);
        assert.ok(exported.headers.get('x-sovereign-attestation-hash'));
        assert.ok(exported.data['preFilingAttestation']);

        // 6b. Exercise manual update check, GET endpoints, empty states & error branches for high branch coverage
        const updRes = await apiReq(srv.url, srv.csrfToken, 'POST', '/api/updates/check', {});
        assert.equal(updRes.status, 200);
        assert.equal(updRes.data['telemetrySent'], false);
        assert.notEqual(updRes.data['currentVersion'], '0.0.0');
        assert.ok(['up-to-date', 'update-available', 'offline-error'].includes(String(updRes.data['status'])));
        assert.equal((await apiReq(srv.url, srv.csrfToken, 'GET', '/api/ai/settings')).status, 200);
        assert.equal((await apiReq(srv.url, srv.csrfToken, 'GET', '/api/ingestion/status')).status, 200);

        // Error branches on platform & firm-ingestion routes
        assert.equal((await apiReq(srv.url, srv.csrfToken, 'POST', '/api/context', { taxYear: 1800 })).status, 400);
        assert.equal((await apiReq(srv.url, srv.csrfToken, 'POST', '/api/modules/toggle', { id: 'nope', enabled: true })).status, 400);
        assert.equal((await apiReq(srv.url, srv.csrfToken, 'POST', '/api/modules/toggle', { id: 'core-accounting', enabled: false })).status, 400);
        assert.equal((await apiReq(srv.url, srv.csrfToken, 'POST', '/api/ai/settings', { provider: 'openai-compatible', endpointUrl: 'https://api.openai.com/v1', irc7216Acknowledged: false })).status, 400);
        assert.equal((await apiReq(srv.url, srv.csrfToken, 'POST', '/api/exports/attest', { acknowledged: false })).status, 400);
        assert.equal((await apiReq(srv.url, srv.csrfToken, 'POST', '/api/firm-server/upgrade', { firmName: 'Dup', adminUsername: 'x', adminPassword: 'Password123!' })).status, 400);
        assert.equal((await apiReq(srv.url, srv.csrfToken, 'POST', '/api/firm-server/login', { username: 'partner', password: 'WrongPassword!' })).status, 401);
        assert.equal((await apiReq(srv.url, srv.csrfToken, 'POST', '/api/firm-server/work/approve', { workId: 'nonexistent' })).status, 400);
        await apiReq(srv.url, srv.csrfToken, 'POST', '/api/firm-server/logout', {});
        assert.equal((await apiReq(srv.url, srv.csrfToken, 'POST', '/api/firm-server/seats', { username: 'u', password: 'Password123!', role: 'preparer' })).status, 401);
        assert.equal((await apiReq(srv.url, srv.csrfToken, 'POST', '/api/firm-server/work/prepare', { workId: 'w2' })).status, 401);
        assert.equal((await apiReq(srv.url, srv.csrfToken, 'POST', '/api/firm-server/work/approve', { workId: 'w2' })).status, 401);
        assert.equal((await apiReq(srv.url, srv.csrfToken, 'POST', '/api/ingestion/mounts', { label: 'Bad', rootPath: '/nonexistent/path/xyz' })).status, 400);
        assert.equal((await apiReq(srv.url, srv.csrfToken, 'POST', '/api/ingestion/run', { sourceDir: '/nonexistent/path/xyz' })).status, 400);

        // Save remote BYOK with 7216 ack so settings page renders IRC 7216 warning banner
        assert.equal((await apiReq(srv.url, srv.csrfToken, 'POST', '/api/ai/settings', { provider: 'openai-compatible', endpointUrl: 'https://api.openai.com/v1', irc7216Acknowledged: true })).status, 200);
        const settingsPage = await (await fetch(`${srv.url}/settings`)).text();
        assert.ok(settingsPage.includes('Star on GitHub'));
        assert.ok(settingsPage.includes('Check for Updates'));
        assert.ok(settingsPage.includes('Send to Support'));
        assert.ok(settingsPage.includes('feedback-details'));
        assert.ok(settingsPage.includes('IRC § 7216'));
        const firmBinderPage = await (await fetch(`${srv.url}/firm`)).text();
        assert.ok(firmBinderPage.includes('Firm Binder'));
        const reportsPage = await (await fetch(`${srv.url}/reports`)).text();
        assert.ok(reportsPage.includes('export-attest-checkbox'));

        // Hit invalid JSON body branches across all POST endpoints for >90% branch coverage
        const postPaths = [
          '/api/context',
          '/api/modules/toggle',
          '/api/terms/accept',
          '/api/ai/settings',
          '/api/ai/chat',
          '/api/feedback/preview',
          '/api/feedback/submit',
          '/api/updates/apply',
          '/api/exports/attest',
          '/api/firm-server/upgrade',
          '/api/firm-server/login',
          '/api/ingestion/mounts',
          '/api/ingestion/run',
        ];
        for (const p of postPaths) {
          const badJson = await fetch(`${srv.url}${p}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'X-Sovereign-CSRF': srv.csrfToken },
            body: '{not-valid-json',
          });
          assert.equal(badJson.status, 400);
        }
        // Exercise remaining branch paths in api-platform.ts & api-firm-ingestion.ts for >90.3% cross-OS branch coverage
        assert.equal((await apiReq(srv.url, srv.csrfToken, 'POST', '/api/context', { taxYear: '2024' })).status, 200);
        assert.equal((await apiReq(srv.url, srv.csrfToken, 'POST', '/api/context', {})).status, 200);
        assert.equal((await apiReq(srv.url, srv.csrfToken, 'POST', '/api/terms/accept', { accepted: true, acceptedBy: '   ' })).status, 400);
        assert.equal((await apiReq(srv.url, srv.csrfToken, 'POST', '/api/ai/settings', {})).status, 200);
        assert.equal((await apiReq(srv.url, srv.csrfToken, 'POST', '/api/feedback/preview', {})).status, 200);
        assert.equal((await apiReq(srv.url, srv.csrfToken, 'POST', '/api/exports/attest', { acknowledged: true })).status, 200);
        // Log back in as partner to hit invalid JSON & invalid role branches while authenticated
        assert.equal((await apiReq(srv.url, srv.csrfToken, 'POST', '/api/firm-server/login', { username: 'partner', password: 'StrongPassword123!' })).status, 200);
        for (const p of ['/api/firm-server/seats', '/api/firm-server/work/prepare', '/api/firm-server/work/approve']) {
          const r = await fetch(`${srv.url}${p}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'X-Sovereign-CSRF': srv.csrfToken },
            body: '{bad',
          });
          assert.equal(r.status, 400);
        }
        assert.equal((await apiReq(srv.url, srv.csrfToken, 'POST', '/api/firm-server/seats', { username: 'x', password: 'Password123!', role: 'wizard' })).status, 400);
        assert.equal((await apiReq(srv.url, srv.csrfToken, 'POST', '/api/firm-server/work/prepare', { workId: 'lock-1', kind: 'period-lock' })).status, 200);
        // Also test /ingestion empty state + terms re-acceptance banner + invalid JSON when logged in
        const emptyDataDir = makeTempDir('sov-empty-ui-');
        const emptySrv = await startSaUiServer({ dir: workDir, dataDir: emptyDataDir, port: 0 });
        try {
          const emptyIng = await (await fetch(`${emptySrv.url}/ingestion`)).text();
          assert.ok(emptyIng.includes('No legacy folders ingested yet'));
          assert.ok(emptyIng.includes('No read-only workpaper mounts configured yet'));
        } finally {
          await emptySrv.close();
          rmSync(emptyDataDir, { recursive: true, force: true });
        }
      } finally {
        await srv.close();
      }

      // 7. CLI sa ui --data-dir --once --json
      const out: string[] = [];
      const code = await uiNoBooksCommand(
        [],
        { books: '', port: '0', dir: workDir, 'data-dir': dataDir, once: true, json: true },
        { out: (s) => { out.push(s); }, err: () => {}, prompt: () => Promise.resolve(''), interactive: false },
      );
      assert.equal(code, 0);
      assert.ok(out.join('').includes('127.0.0.1'));
    } finally {
      rmSync(workDir, { recursive: true, force: true });
      rmSync(dataDir, { recursive: true, force: true });
      rmSync(legacyDir, { recursive: true, force: true });
      if (prevUpdates === undefined) delete process.env['SOVEREIGN_UPDATES_URL'];
      else process.env['SOVEREIGN_UPDATES_URL'] = prevUpdates;
      if (prevGithub === undefined) delete process.env['SOVEREIGN_GITHUB_RELEASES_URL'];
      else process.env['SOVEREIGN_GITHUB_RELEASES_URL'] = prevGithub;
      await new Promise<void>((resolve, reject) => {
        updatesServer.close((err) => (err ? reject(err) : resolve()));
      });
    }
  });
});
