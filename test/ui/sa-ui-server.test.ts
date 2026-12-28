import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { main, type Io } from '../../src/cli/main.ts';
import { assertLoopbackBindHost, startSaUiServer } from '../../src/ui/index.ts';

const dirs: string[] = [];
function makeTmp(): string {
  const d = mkdtempSync(join(tmpdir(), 'sa-ui-p5-'));
  dirs.push(d);
  return d;
}

afterEach(() => {
  while (dirs.length > 0) {
    const d = dirs.pop();
    if (d !== undefined) rmSync(d, { recursive: true, force: true });
  }
});

function rawHttp(input: {
  readonly port: number;
  readonly path: string;
  readonly method?: string;
  readonly headers?: Record<string, string>;
  readonly body?: string;
}): Promise<{ readonly status: number; readonly headers: Record<string, string | string[] | undefined>; readonly body: string }> {
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      {
        hostname: '127.0.0.1',
        port: input.port,
        path: input.path,
        method: input.method ?? 'GET',
        headers: input.headers ?? {},
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () =>
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body: Buffer.concat(chunks).toString('utf8'),
          }),
        );
      },
    );
    req.on('error', reject);
    if (input.body !== undefined) req.write(input.body);
    req.end();
  });
}

function captureIo(): { io: Io; out: string[]; err: string[] } {
  const out: string[] = [];
  const err: string[] = [];
  return {
    out,
    err,
    io: {
      out: (s) => out.push(s),
      err: (s) => err.push(s),
      interactive: false,
      prompt: () => Promise.resolve(''),
    },
  };
}

describe('P5 Loopback-Only Interactive Workspace Shell (sa ui)', () => {
  it('enforces loopback bind, DNS-rebinding Host check, Origin check, CSRF token, and strict CSP', async () => {
    assert.throws(() => assertLoopbackBindHost('0.0.0.0'), /non-loopback/);
    assert.throws(() => assertLoopbackBindHost('192.168.1.10'), /non-loopback/);

    const dir = makeTmp();
    const linkDir = join(dir, 'sym-root');
    const realDir = join(dir, 'real-root');
    const srv = await startSaUiServer({ dir: realDir, port: 0 });
    try {
      // Symlinked workspace root refused (FM-031)
      symlinkSync(realDir, linkDir);
      await assert.rejects(() => startSaUiServer({ dir: linkDir, port: 0 }), /symlink/);

      // DNS rebinding Host header blocked
      const rebind = await rawHttp({ port: srv.port, path: '/api/status', headers: { Host: 'evil.example:80' } });
      assert.equal(rebind.status, 403);

      // Cross-origin Origin header blocked
      const crossOrigin = await rawHttp({
        port: srv.port,
        path: '/api/status',
        headers: { Host: `127.0.0.1:${String(srv.port)}`, Origin: 'https://evil.example' },
      });
      assert.equal(crossOrigin.status, 403);

      // POST without CSRF token blocked
      const noCsrf = await rawHttp({
        port: srv.port,
        path: '/api/setup',
        method: 'POST',
        headers: { Host: `127.0.0.1:${String(srv.port)}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ tier: 'business', name: 'No CSRF LLC', templateId: 'sole-prop-schedule-c' }),
      });
      assert.equal(noCsrf.status, 403);

      // GET / renders First-Run Guided Setup Wizard with strict CSP & security headers
      const home = await rawHttp({ port: srv.port, path: '/', headers: { Host: `127.0.0.1:${String(srv.port)}` } });
      assert.equal(home.status, 200);
      assert.equal(String(home.headers['content-security-policy']).includes("script-src 'self'"), true);
      assert.equal(home.headers['x-content-type-options'], 'nosniff');
      assert.equal(home.headers['x-frame-options'], 'DENY');
      assert.equal(home.body.includes('Welcome to Sovereign Accounting'), true);
      assert.equal(home.body.includes('sov-emblem'), true);

      // Assets served offline with strict headers
      const css = await rawHttp({ port: srv.port, path: '/assets/sovereign.css', headers: { Host: `127.0.0.1:${String(srv.port)}` } });
      assert.equal(css.status, 200);
      assert.equal(css.body.includes('#C9A24B'), true);
      const js = await rawHttp({ port: srv.port, path: '/assets/app.js', headers: { Host: `127.0.0.1:${String(srv.port)}` } });
      assert.equal(js.status, 200);
      assert.equal(js.body.includes('X-Sovereign-CSRF'), true);
    } finally {
      await srv.close();
    }
  });

  it('completes First-Run Guided Setup Wizard and Instant Multi-Client Switching over CSRF-protected API', async () => {
    const dir = makeTmp();
    const srv = await startSaUiServer({ dir, port: 0 });
    const headers = {
      Host: `127.0.0.1:${String(srv.port)}`,
      Origin: `http://127.0.0.1:${String(srv.port)}`,
      'Content-Type': 'application/json',
      'X-Sovereign-CSRF': srv.csrfToken,
    };
    try {
      // Uninitialized status
      const st0 = await rawHttp({ port: srv.port, path: '/api/status', headers });
      assert.equal(st0.status, 200);
      assert.equal((JSON.parse(st0.body) as { initialized: boolean }).initialized, false);

      // Create Client 1 via Guided Setup Wizard API
      const c1 = await rawHttp({
        port: srv.port,
        path: '/api/setup',
        method: 'POST',
        headers,
        body: JSON.stringify({
          tier: 'firm',
          name: 'Alpha Marine LLC',
          ownerHandle: 'tyler',
          ownerName: 'Tyler Tolbert',
          templateId: 's-corp',
        }),
      });
      assert.equal(c1.status, 201);

      // Create Client 2
      const c2 = await rawHttp({
        port: srv.port,
        path: '/api/setup',
        method: 'POST',
        headers,
        body: JSON.stringify({
          tier: 'personal',
          name: 'Personal 2026',
          ownerHandle: 'tyler',
          ownerName: 'Tyler Tolbert',
          templateId: 'personal',
        }),
      });
      assert.equal(c2.status, 201);

      // List clients & switch back to alpha-marine-llc
      const listRes = await rawHttp({ port: srv.port, path: '/api/clients', headers });
      assert.equal((JSON.parse(listRes.body) as { clients: unknown[] }).clients.length, 2);

      const sw = await rawHttp({
        port: srv.port,
        path: '/api/switch-client',
        method: 'POST',
        headers,
        body: JSON.stringify({ clientId: 'alpha-marine-llc' }),
      });
      assert.equal(sw.status, 200);

      // Dashboard now renders verified workspace shell for Alpha Marine LLC
      const dash = await rawHttp({ port: srv.port, path: '/', headers });
      assert.equal(dash.status, 200);
      assert.equal(dash.body.includes('Alpha Marine LLC'), true);
      assert.equal(dash.body.includes('sov-client-switcher'), true);

      // Malformed JSON, array JSON, duplicate setup, unknown client switch, and unknown routes
      const badJson = await rawHttp({ port: srv.port, path: '/api/setup', method: 'POST', headers, body: '{bad' });
      assert.equal(badJson.status, 400);
      const arrJson = await rawHttp({ port: srv.port, path: '/api/setup', method: 'POST', headers, body: '[]' });
      assert.equal(arrJson.status, 400);
      const emptySetup = await rawHttp({ port: srv.port, path: '/api/setup', method: 'POST', headers, body: JSON.stringify({ name: '' }) });
      assert.equal(emptySetup.status, 400);
      const badTier = await rawHttp({ port: srv.port, path: '/api/setup', method: 'POST', headers, body: JSON.stringify({ tier: 'invalid', name: 'X' }) });
      assert.equal(badTier.status, 400);
      const dupSetup = await rawHttp({ port: srv.port, path: '/api/setup', method: 'POST', headers, body: JSON.stringify({ tier: 'firm', name: 'Alpha Marine LLC', templateId: 's-corp' }) });
      assert.equal(dupSetup.status, 400);
      const emptyBody = await rawHttp({ port: srv.port, path: '/api/switch-client', method: 'POST', headers, body: '' });
      assert.equal(emptyBody.status, 404);
      const badSwitch = await rawHttp({ port: srv.port, path: '/api/switch-client', method: 'POST', headers, body: JSON.stringify({ clientId: 'missing-client' }) });
      assert.equal(badSwitch.status, 404);
      const missing = await rawHttp({ port: srv.port, path: '/api/nope', headers });
      assert.equal(missing.status, 404);
      const missingPage = await rawHttp({ port: srv.port, path: '/no-such-page', headers });
      assert.equal(missingPage.status, 404);
    } finally {
      await srv.close();
    }
  });

  it('starts and shuts down cleanly via sa ui CLI command', async () => {
    const dir = makeTmp();
    const c1 = captureIo();
    assert.equal(await main(['ui', '--dir', dir, '--port', '0', '--json', '--once'], c1.io), 0);
    const out = JSON.parse(c1.out.join('')) as { url: string };
    assert.equal(out.url.startsWith('http://127.0.0.1:'), true);

    const cText = captureIo();
    assert.equal(await main(['ui', '--dir', dir, '--port', '0', '--once'], cText.io), 0);
    assert.equal(cText.out.join('\n').includes('loopback-only'), true);

    const cDbg = captureIo();
    assert.equal(await main(['ui', '--dir', dir, '--port', '0', '--once', '--debug-log', join(dir, 'cli-dbg.jsonl')], cDbg.io), 0);
    assert.equal(cDbg.out.join('\n').includes('Debug JSONL log enabled'), true);

    // Interactive mode waits for SIGINT and shuts down cleanly (deterministic, no sleep)
    const intOut: string[] = [];
    const intIo: Io = {
      out: (s) => {
        intOut.push(s);
        if (s.includes('listening at')) queueMicrotask(() => process.emit('SIGINT'));
      },
      err: () => undefined,
      interactive: true,
      prompt: () => Promise.resolve(''),
    };
    assert.equal(await main(['ui', '--dir', dir, '--port', '0'], intIo), 0);
    assert.equal(intOut.some((s) => s.includes('listening at')), true);

    // Hidden launchers have no TTY. sa ui must stay up until SIGTERM unless --once is set.
    const hiddenOut: string[] = [];
    const hiddenIo: Io = {
      out: (s) => {
        hiddenOut.push(s);
        if (s.includes('listening at')) queueMicrotask(() => process.emit('SIGINT'));
      },
      err: () => undefined,
      interactive: false,
      prompt: () => Promise.resolve(''),
    };
    assert.equal(await main(['ui', '--dir', dir, '--port', '0'], hiddenIo), 0);
    assert.equal(hiddenOut.some((s) => s.includes('listening at')), true);

    const cBad = captureIo();
    assert.equal(await main(['ui', '--dir', dir, '--port', '99999'], cBad.io), 2);
  });

  it('opens an existing root books.sqlite directly and reports verified status', async () => {
    const { Books } = await import('../../src/core/books.ts');
    const dir = makeTmp();
    const rootBooks = join(dir, 'books.sqlite');
    const b = Books.create(rootBooks, { name: 'Direct Root Co' });
    b.close();

    const srv = await startSaUiServer({ dir, booksPath: rootBooks, port: 0 });
    const headers = { Host: `127.0.0.1:${String(srv.port)}` };
    try {
      const st = await rawHttp({ port: srv.port, path: '/api/status', headers });
      assert.equal(st.status, 200);
      assert.equal((JSON.parse(st.body) as { initialized: boolean }).initialized, true);

      // Exercise all workspace page routes & security edge branches
      for (const p of ['/transactions', '/reconcile', '/arap', '/reports', '/firm', '/settings', '/setup']) {
        const r = await rawHttp({ port: srv.port, path: p, headers });
        assert.equal(r.status, 200);
      }
      const { isAllowedHostHeader, isValidCsrfToken, renderWorkspaceShellPage } = await import('../../src/ui/index.ts');
      assert.equal(isAllowedHostHeader(undefined, srv.port), false);
      assert.equal(isValidCsrfToken(undefined, srv.csrfToken), false);
      assert.equal(renderWorkspaceShellPage(srv.session, 'home', srv.csrfToken, { customMainHtml: '<p>Custom</p>' }).includes('Custom'), true);

      const clients = await rawHttp({ port: srv.port, path: '/api/clients', headers });
      assert.equal((JSON.parse(clients.body) as { clients: { name: string }[] }).clients[0]?.name, 'Direct Root Co');
    } finally {
      await srv.close();
    }
  });
  it('writes structured JSONL events with CSRF redaction when --debug-log is enabled, refuses symlinks, and stays off by default', async () => {
    const { existsSync, readFileSync, writeFileSync } = await import('node:fs');
    const dir = makeTmp();
    const logPath = join(dir, 'debug.jsonl');

    // Symlink target refused (FM-031)
    const realFile = join(dir, 'real.jsonl');
    const linkFile = join(dir, 'link.jsonl');
    writeFileSync(realFile, '');
    symlinkSync(realFile, linkFile);
    await assert.rejects(() => startSaUiServer({ dir, port: 0, debugLogPath: linkFile }), /symlink/);

    // Off by default: POST /api/debug-log returns logged:false and writes nothing
    const srvOff = await startSaUiServer({ dir, port: 0 });
    try {
      const hOff = {
        Host: `127.0.0.1:${String(srvOff.port)}`,
        'Content-Type': 'application/json',
        'X-Sovereign-CSRF': srvOff.csrfToken,
      };
      const rOff = await rawHttp({
        port: srvOff.port,
        path: '/api/debug-log',
        method: 'POST',
        headers: hOff,
        body: JSON.stringify({ kind: 'click', testid: 'nav-home' }),
      });
      assert.equal(rOff.status, 200);
      assert.equal((JSON.parse(rOff.body) as { logged: boolean }).logged, false);
      assert.equal(existsSync(logPath), false);
    } finally {
      await srvOff.close();
    }

    // Opt-in enabled: records nav, api, click, client_error and redacts secret/csrf keys
    const srvOn = await startSaUiServer({ dir, port: 0, debugLogPath: logPath });
    try {
      const hOn = {
        Host: `127.0.0.1:${String(srvOn.port)}`,
        'Content-Type': 'application/json',
        'X-Sovereign-CSRF': srvOn.csrfToken,
      };
      const page = await rawHttp({ port: srvOn.port, path: '/', headers: hOn });
      assert.equal(page.body.includes('data-testid="nav-home"'), true);
      assert.equal(page.body.includes('meta name="sov-debug"'), true);

      await rawHttp({ port: srvOn.port, path: '/api/status', headers: hOn });
      const clickRes = await rawHttp({
        port: srvOn.port,
        path: '/api/debug-log',
        method: 'POST',
        headers: hOn,
        body: JSON.stringify({ kind: 'click', testid: 'btn-theme-toggle', csrf: 'TOP-SECRET', x: 12, y: 34 }),
      });
      assert.equal(clickRes.status, 200);
      assert.equal((JSON.parse(clickRes.body) as { logged: boolean }).logged, true);

      const badKind = await rawHttp({
        port: srvOn.port,
        path: '/api/debug-log',
        method: 'POST',
        headers: hOn,
        body: JSON.stringify({ kind: 'invalid_kind' }),
      });
      assert.equal(badKind.status, 400);

      const lines = readFileSync(logPath, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as Record<string, unknown>);
      assert.equal(lines.some((e) => e['kind'] === 'nav'), true);
      assert.equal(lines.some((e) => e['kind'] === 'api'), true);
      const clickEvt = lines.find((e) => e['kind'] === 'click');
      assert.equal(clickEvt?.['testid'], 'btn-theme-toggle');
      assert.equal(clickEvt?.['csrf'], '[REDACTED]');

      // Exercise long string truncation, non-primitive drop, and __proto__ filter
      const longRes = await rawHttp({
        port: srvOn.port,
        path: '/api/debug-log',
        method: 'POST',
        headers: hOn,
        body: JSON.stringify({
          kind: 'client_error',
          message: 'x'.repeat(600),
          nested: { ignored: true },
          ok: true,
          __proto__: { polluted: true },
        }),
      });
      assert.equal(longRes.status, 200);
      assert.equal(({} as Record<string, unknown>)['polluted'], undefined);

      // Exercise non-existent API route + non-existent HTML route + invalid switch body
      const nfApi = await rawHttp({ port: srvOn.port, path: '/api/nope', headers: hOn });
      assert.equal(nfApi.status, 404);
      const nfPage = await rawHttp({ port: srvOn.port, path: '/unknown-page', headers: hOn });
      assert.equal(nfPage.status, 404);
      const badSwitch = await rawHttp({
        port: srvOn.port,
        path: '/api/switch-client',
        method: 'POST',
        headers: hOn,
        body: JSON.stringify({ slug: 'missing', year: '2026' }),
      });
      assert.equal(badSwitch.status, 404);
    } finally {
      await srvOn.close();
    }
  });
});
