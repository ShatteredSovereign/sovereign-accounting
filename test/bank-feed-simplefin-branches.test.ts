import { strict as assert } from 'node:assert';
import { createServer, type Server } from 'node:http';
import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { main, type Io } from '../src/cli/main.ts';
import { Books } from '../src/core/index.ts';
import {
  claimSimpleFinSetupToken,
  decodeSimpleFinSetupToken,
  fetchSimpleFinAccounts,
  parseSimpleFinAccountsJson,
} from '../src/intake/index.ts';
import { simpleFinRequest } from '../src/intake/bank-feed/http.ts';
import { isoDateToEndEpoch, isoDateToStartEpoch } from '../src/intake/bank-feed/import.ts';
import { bankFeedFromStatementFile } from '../src/intake/bank-feed/normalize.ts';
import { stripUrlCredentials } from '../src/intake/bank-feed/redact.ts';
import { assertSafeSimpleFinUrl } from '../src/intake/bank-feed/ssrf.ts';
import { defaultSimpleFinPolicy } from '../src/intake/bank-feed/ssrf.ts';
import { loadBankFeedLedger } from '../src/intake/bank-feed/ledger.ts';
import { loadSimpleFinAccessUrl, saveSimpleFinAccessUrl, simpleFinClaimedAt } from '../src/intake/simplefin/store.ts';
import { startSaUiServer } from '../src/ui/index.ts';
import { tempDir } from './helpers.ts';

function io(): Io {
  return { out: () => undefined, err: () => undefined, interactive: false, prompt: () => Promise.resolve('') };
}

async function sa(args: string[]): Promise<number> {
  return main(args, io());
}

function setupBooks(): { dir: string; booksPath: string } {
  const dir = tempDir();
  const booksPath = join(dir, 'books.sqlite');
  const books = Books.create(booksPath, { name: 'Branch Co. (SYNTHETIC)' });
  books.addActor({ handle: 'alex', kind: 'human', displayName: 'Alex Test' }, 'system');
  books.close();
  return { dir, booksPath };
}

describe('SimpleFIN and bank-feed branch coverage', () => {
  it('covers SSRF host classes, DNS, token edge cases, and URL helpers', async () => {
    await assert.rejects(() => assertSafeSimpleFinUrl('not a url', { resolveDns: false }, 'claim'), /valid absolute URL/);
    await assert.rejects(() => assertSafeSimpleFinUrl('https://metadata.google.internal/x', { resolveDns: false }, 'claim'), /not allowed/);
    await assert.rejects(() => assertSafeSimpleFinUrl('https://10.0.0.8/x', { resolveDns: false }, 'access'), /private/);
    await assert.rejects(() => assertSafeSimpleFinUrl('https://172.16.0.2/x', { resolveDns: false }, 'access'), /private/);
    await assert.rejects(() => assertSafeSimpleFinUrl('https://100.64.0.1/x', { resolveDns: false }, 'access'), /private/);
    await assert.rejects(() => assertSafeSimpleFinUrl('https://[::1]/x', { resolveDns: false }, 'access'), /private/);
    await assert.rejects(() => assertSafeSimpleFinUrl('https://[fd12::1]/x', { resolveDns: false }, 'access'), /private/);
    await assert.rejects(() => assertSafeSimpleFinUrl('https://[fe80::1]/x', { resolveDns: false }, 'access'), /private/);
    await assert.rejects(() => assertSafeSimpleFinUrl('https://[::ffff:127.0.0.1]/x', { resolveDns: false }, 'access'), /private/);
    const loop = await assertSafeSimpleFinUrl('http://127.0.0.1/claim', { allowLoopbackForTests: true, resolveDns: false }, 'claim');
    assert.equal(loop.hostname, '127.0.0.1');
    await assert.rejects(() => decodeSimpleFinSetupToken('', { resolveDns: false }), /required/);
    await assert.rejects(() => decodeSimpleFinSetupToken('YQ==', { resolveDns: false }), /empty or invalid|HTTPS|valid/);
    await assert.rejects(() => decodeSimpleFinSetupToken('A'.repeat(8193), { resolveDns: false }), /too long/);
    const nulToken = Buffer.from('https://bridge.example.test/claim\0x', 'utf8').toString('base64');
    await assert.rejects(() => decodeSimpleFinSetupToken(nulToken, { resolveDns: false }), /empty or invalid/);
    assert.equal(stripUrlCredentials(':::'), '[redacted-url]');
    assert.equal(defaultSimpleFinPolicy({}).allowLoopbackForTests, undefined);
    assert.equal(defaultSimpleFinPolicy({ SA_SIMPLEFIN_TEST_LOOPBACK: '1' }).allowLoopbackForTests, true);
    const resolved = await assertSafeSimpleFinUrl('https://example.com/claim', { resolveDns: true }, 'claim');
    assert.equal(resolved.hostname, 'example.com');
  });

  it('covers parser fallbacks, HTTP timeout/abort, claim failures, and store corruption', async () => {
    const parsed = parseSimpleFinAccountsJson(JSON.stringify({
      errors: ['bank down', 12],
      accounts: [{
        id: 'A1',
        balance: '1.00',
        transactions: [
          { id: 'T1', posted: 1_772_323_200, amount: '0.00', description: 'zero' },
          { id: 'T2', posted: 1_772_323_200, amount: '1.25', description: 'desc-only' },
          { id: 'T3', posted: 1_772_323_200, amount: '2.00', memo: 'memo-only' },
        ],
      }],
    }));
    assert.equal(parsed.errors[1], 'error[1]');
    assert.equal(parsed.accounts[0]?.transactions.length, 2);
    assert.throws(() => parseSimpleFinAccountsJson('[]'), /must be an object/);
    assert.throws(() => parseSimpleFinAccountsJson(JSON.stringify({ accounts: {} })), /missing accounts/);
    assert.throws(() => parseSimpleFinAccountsJson(JSON.stringify({ accounts: [{ id: 'A', balance: '1.00' }] })), /transactions must be an array/);
    assert.throws(() => parseSimpleFinAccountsJson(JSON.stringify({
      accounts: [{ id: 'A', balance: '1.00', transactions: [{ id: 'T', posted: 1.5, amount: '1.00' }] }],
    })), /Unix epoch/);

    await assert.rejects(
      () => simpleFinRequest({ url: 'https://bridge.example.test/x', method: 'GET', headers: {} }, {
        timeoutMs: 20,
        transport: (req) => new Promise((_resolve, reject) => {
          req.signal.addEventListener('abort', () => {
            const err = new Error('aborted');
            err.name = 'AbortError';
            reject(err);
          });
        }),
      }),
      /timed out/,
    );
    await assert.rejects(
      () => simpleFinRequest({ url: 'https://bridge.example.test/x', method: 'GET', headers: {} }, {
        transport: () => Promise.reject(new Error('socket hang up')),
      }),
      /request failed/,
    );

    const { booksPath } = setupBooks();
    await assert.rejects(
      () => claimSimpleFinSetupToken(booksPath, Buffer.from('https://bridge.example.test/claim', 'utf8').toString('base64'), {
        resolveDns: false,
        transport: () => Promise.resolve({ status: 403, headers: {}, body: Buffer.from('no') }),
      }),
      /HTTP 403/,
    );
    await assert.rejects(
      () => claimSimpleFinSetupToken(booksPath, Buffer.from('https://bridge.example.test/claim', 'utf8').toString('base64'), {
        resolveDns: false,
        transport: () => Promise.resolve({ status: 200, headers: {}, body: Buffer.from('   ') }),
      }),
      /empty Access URL/,
    );
    await assert.rejects(() => loadSimpleFinAccessUrl(booksPath, { resolveDns: false }), /claim a Setup Token first/);
    await saveSimpleFinAccessUrl(booksPath, 'https://demo-user:demo-pass@bridge.example.test/simplefin', { resolveDns: false });
    writeFileSync(join(booksPath, '..', '.sa-bank-feed', 'simplefin-access.enc.json'), '{not json');
    assert.equal(simpleFinClaimedAt(booksPath), null);
    mkdirSync(join(booksPath, '..', '.sa-bank-feed'), { recursive: true });
    writeFileSync(join(booksPath, '..', '.sa-bank-feed', 'intake-ledger.json'), '{bad');
    assert.throws(() => loadBankFeedLedger(booksPath), /corrupt/);
    assert.throws(() => isoDateToStartEpoch('03/01/2026'), /YYYY|2026-01-31|date must/);
    assert.throws(() => isoDateToEndEpoch('nope'), /date must/);
    assert.equal(isoDateToStartEpoch('2026-03-01') > 0, true);
    assert.equal(isoDateToEndEpoch('2026-03-01') > isoDateToStartEpoch('2026-03-01'), true);
    writeFileSync(join(booksPath, '..', '.sa-bank-feed', 'simplefin-access.enc.json'), JSON.stringify({ schemaVersion: 'nope', claimedAt: 1 }));
    assert.equal(simpleFinClaimedAt(booksPath), null);
    writeFileSync(join(booksPath, '..', '.sa-bank-feed', 'intake-ledger.json'), JSON.stringify({ schemaVersion: 'nope', records: [] }));
    assert.throws(() => loadBankFeedLedger(booksPath), /corrupt/);
    assert.throws(() => bankFeedFromStatementFile(Buffer.from('x'), 'notes.txt', '1000'), /ofx, .qfx, .qbo/);
    await assert.rejects(
      () => fetchSimpleFinAccounts('https://demo-user:demo-pass@bridge.example.test/simplefin', { startEpoch: 1, endEpoch: 2 }, {
        resolveDns: false,
        transport: () => Promise.resolve({
          status: 200,
          headers: {},
          body: Buffer.from(JSON.stringify({ errors: ['nope'], accounts: [] }), 'utf8'),
        }),
      }),
      /reported an error/,
    );
  });

  it('covers CLI usage errors, JSON claim/status, CSV import, and UI SimpleFIN routes', async () => {
    const { dir, booksPath } = setupBooks();
    const B = ['--books', booksPath];
    assert.equal(await sa(['bank', 'simplefin', 'claim', ...B]), 2);
    assert.equal(await sa(['bank', 'import', ...B]), 2);
    const txt = join(dir, 'notes.txt');
    writeFileSync(txt, 'hello');
    assert.equal(await sa(['bank', 'import', txt, '--as', 'alex', ...B]), 1);
    const csv = join(dir, 'ok.csv');
    writeFileSync(csv, 'Date,Description,Amount\n2026-03-01,Coffee,-4.50\n');
    assert.equal(await sa(['bank', 'import', csv, '--as', 'alex', '--offset-account', '6999', '--json', ...B]), 0);
    assert.equal(await sa(['bank', 'simplefin', 'sync', '--as', 'alex', '--start', '2026-03-01', ...B]), 2);
    assert.equal(await sa(['bank', 'simplefin', 'status', ...B]), 0);
    const link = join(dir, 'link.csv');
    try {
      symlinkSync(csv, link);
      assert.equal(await sa(['bank', 'import', link, '--as', 'alex', ...B]), 1);
    } catch {
      // Windows may refuse symlink creation without extra privilege.
    }

    assert.equal(await sa(['bank', 'simplefin', 'claim', '%%%%', '--json', ...B]), 1);

    const uiDir = tempDir();
    const srv = await startSaUiServer({ dir: uiDir, port: 0 });
    const headers = {
      Host: `127.0.0.1:${String(srv.port)}`,
      Origin: `http://127.0.0.1:${String(srv.port)}`,
      'Content-Type': 'application/json',
      'X-Sovereign-CSRF': srv.csrfToken,
    };
    try {
      const uninit = await fetch(`http://127.0.0.1:${String(srv.port)}/api/bank/simplefin/status`, { headers });
      assert.equal(uninit.status, 400);
      const setup = await fetch(`http://127.0.0.1:${String(srv.port)}/api/setup`, {
        method: 'POST', headers, body: JSON.stringify({ name: 'UI Feed LLC', ownerHandle: 'owner', ownerName: 'Owner' }),
      });
      assert.equal(setup.status, 201);
      const status = await fetch(`http://127.0.0.1:${String(srv.port)}/api/bank/simplefin/status`, { headers });
      assert.equal(status.status, 200);
      const missing = await fetch(`http://127.0.0.1:${String(srv.port)}/api/bank/simplefin/claim`, {
        method: 'POST', headers, body: JSON.stringify({}),
      });
      assert.equal(missing.status, 400);
      const badClaim = await fetch(`http://127.0.0.1:${String(srv.port)}/api/bank/simplefin/claim`, {
        method: 'POST', headers, body: JSON.stringify({ setupToken: '%%%%' }),
      });
      assert.equal(badClaim.status, 400);
      const badSync = await fetch(`http://127.0.0.1:${String(srv.port)}/api/bank/simplefin/sync`, {
        method: 'POST', headers, body: JSON.stringify({}),
      });
      assert.equal(badSync.status, 400);
      const badJson = await fetch(`http://127.0.0.1:${String(srv.port)}/api/bank/simplefin/claim`, {
        method: 'POST', headers, body: '{',
      });
      assert.equal(badJson.status >= 400, true);
      const page = await fetch(`http://127.0.0.1:${String(srv.port)}/transactions`, { headers });
      const html = await page.text();
      assert.equal(html.includes('data-testid="simplefin-token-input"'), true);
      const qbo = '<OFX><STMTTRN><TRNTYPE>DEBIT<DTPOSTED>20260303<TRNAMT>-3.00<FITID>QBO-1<NAME>QBO Row</STMTTRN></OFX>';
      const imported = await fetch(`http://127.0.0.1:${String(srv.port)}/api/import`, {
        method: 'POST', headers, body: JSON.stringify({ filename: 'card.qbo', content: qbo, bankAccount: '1000' }),
      });
      assert.equal(imported.status, 201);
    } finally {
      await srv.close();
    }

    const loop = createServer((req, res) => {
      if (req.method === 'POST') {
        const addr = loop.address() as { port: number };
        res.writeHead(200, { 'Content-Type': 'text/plain' });
        res.end(`http://127.0.0.1:${String(addr.port)}/simplefin`);
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        errors: [],
        accounts: [{
          id: 'CHK-LOOP',
          name: 'Loop Checking',
          currency: 'USD',
          balance: '10.00',
          transactions: [{ id: 'L1', posted: 1_772_323_200, amount: '-1.00', payee: 'Loop Payee' }],
        }],
      }));
    });
    await new Promise<void>((resolve) => { loop.listen(0, '127.0.0.1', () => resolve()); });
    const loopPort = (loop.address() as { port: number }).port;
    const loopToken = Buffer.from(`http://127.0.0.1:${String(loopPort)}/claim`, 'utf8').toString('base64');
    process.env['SA_SIMPLEFIN_TEST_LOOPBACK'] = '1';
    const uiLoopDir = tempDir();
    const ui = await startSaUiServer({ dir: uiLoopDir, port: 0, simpleFinAllowLoopback: true });
    const uiHeaders = {
      Host: `127.0.0.1:${String(ui.port)}`,
      Origin: `http://127.0.0.1:${String(ui.port)}`,
      'Content-Type': 'application/json',
      'X-Sovereign-CSRF': ui.csrfToken,
    };
    try {
      assert.equal(await sa(['bank', 'simplefin', 'claim', '--token', loopToken, '--json', ...B]), 0);
      assert.equal(await sa(['bank', 'simplefin', 'sync', '--as', 'alex', '--from', '2026-03-01', '--to', '2026-03-02', ...B]), 0);
      assert.equal(await sa(['bank', 'simplefin', 'status', ...B]), 0);
      const setup = await fetch(`http://127.0.0.1:${String(ui.port)}/api/setup`, {
        method: 'POST', headers: uiHeaders, body: JSON.stringify({ name: 'UI Loop LLC', ownerHandle: 'owner', ownerName: 'Owner' }),
      });
      assert.equal(setup.status, 201);
      const claimed = await fetch(`http://127.0.0.1:${String(ui.port)}/api/bank/simplefin/claim`, {
        method: 'POST', headers: uiHeaders, body: JSON.stringify({ setupToken: loopToken }),
      });
      assert.equal(claimed.status, 201);
      const claimedBody = await claimed.text();
      assert.equal(claimedBody.includes(loopToken), false);
      assert.equal(claimedBody.includes('127.0.0.1'), false);
      const status = await fetch(`http://127.0.0.1:${String(ui.port)}/api/bank/simplefin/status`, { headers: uiHeaders });
      const statusJson = await status.json() as { claimed: boolean; claimedAt: string | null };
      assert.equal(statusJson.claimed, true);
      const synced = await fetch(`http://127.0.0.1:${String(ui.port)}/api/bank/simplefin/sync`, {
        method: 'POST', headers: uiHeaders, body: JSON.stringify({}),
      });
      assert.equal(synced.status, 200);
      const syncJson = await synced.json() as { importedCount: number; skippedDuplicateCount: number; batchId: string };
      assert.equal(syncJson.importedCount, 1);
      assert.match(syncJson.batchId, /^bf-/);
      const again = await fetch(`http://127.0.0.1:${String(ui.port)}/api/bank/simplefin/sync`, {
        method: 'POST', headers: uiHeaders, body: JSON.stringify({}),
      });
      const againJson = await again.json() as { importedCount: number; skippedDuplicateCount: number };
      assert.equal(againJson.importedCount, 0);
      assert.equal(againJson.skippedDuplicateCount, 1);
      const claimedPage = await fetch(`http://127.0.0.1:${String(ui.port)}/transactions`, { headers: uiHeaders });
      const claimedHtml = await claimedPage.text();
      assert.equal(claimedHtml.includes('Claimed at'), true);
      assert.equal(claimedHtml.includes('Access URL is stored encrypted'), true);
      assert.equal(claimedHtml.includes(loopToken), false);
      assert.equal(claimedHtml.includes('/simplefin'), false);
    } finally {
      delete process.env['SA_SIMPLEFIN_TEST_LOOPBACK'];
      await ui.close();
      await new Promise<void>((resolve, reject) => { loop.close((err) => (err ? reject(err) : resolve())); });
    }
  });

  it('covers default fetch against a loopback fixture including oversized Content-Length', async () => {
    const server: Server = createServer((req, res) => {
      if (req.url?.includes('big')) {
        res.writeHead(200, { 'Content-Length': '999999', 'Content-Type': 'text/plain' });
        res.end('tiny');
        return;
      }
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      res.end('ok');
    });
    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', () => resolve());
    });
    const port = (server.address() as { port: number }).port;
    try {
      const ok = await simpleFinRequest(
        { url: `http://127.0.0.1:${String(port)}/ok`, method: 'GET', headers: {} },
        { allowLoopbackForTests: true },
      );
      assert.equal(Buffer.from(ok.body).toString('utf8'), 'ok');
      await assert.rejects(
        () => simpleFinRequest(
          { url: `http://127.0.0.1:${String(port)}/big`, method: 'GET', headers: {} },
          { allowLoopbackForTests: true, maxResponseBytes: 16 },
        ),
        /size cap/,
      );
    } finally {
      await new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      });
    }
  });
});
