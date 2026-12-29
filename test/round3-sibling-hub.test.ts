import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  SIBLING_UI_CATALOG,
  getSiblingAppDescriptor,
  isSiblingAppSlug,
  listSiblingHubEntries,
  loadSiblingEndpoints,
  parseHubProxyPath,
  probeSiblingEndpoint,
  removeSiblingEndpoint,
  renderSiblingOfflinePage,
  rewriteSiblingHtml,
  saveSiblingEndpoint,
  validateLoopbackEndpointUrl,
} from '../src/modules/index.ts';
import { startSaUiServer } from '../src/ui/index.ts';

function makeTmpDir(): string {
  return mkdtempSync(join(tmpdir(), 'sov-hub-test-'));
}

async function startMockSibling(handler: (url: string, method: string, body: string) => { status: number; contentType: string; body: string; extraHeaders?: Record<string, string> }): Promise<{ server: Server; url: string; close: () => Promise<void> }> {
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const out = handler(req.url ?? '/', req.method ?? 'GET', Buffer.concat(chunks).toString('utf8'));
      res.writeHead(out.status, {
        'Content-Type': out.contentType,
        ...(out.extraHeaders ?? {}),
      });
      res.end(out.body);
    });
  });
  await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', () => resolve()); });
  const port = (server.address() as AddressInfo).port;
  return {
    server,
    url: `http://127.0.0.1:${String(port)}`,
    close: () => new Promise<void>((resolve, reject) => {
      server.closeAllConnections();
      server.close((err) => (err ? reject(err) : resolve()));
    }),
  };
}

describe('Round 3 — Sibling UI Hub & Loopback Reverse Proxy', () => {
  it('exposes all 7 sibling modules and rejects prototype-pollution slugs (FM-026)', () => {
    assert.equal(SIBLING_UI_CATALOG.length, 7);
    assert.equal(isSiblingAppSlug('tax-prep'), true);
    assert.equal(isSiblingAppSlug('__proto__'), false);
    assert.equal(isSiblingAppSlug('constructor'), false);
    assert.equal(getSiblingAppDescriptor('__proto__'), undefined);
    assert.equal(getSiblingAppDescriptor('payroll')?.cliBin, 'spay');
  });

  it('enforces strict loopback-only SSRF validation on sibling endpoint URLs', () => {
    assert.equal(validateLoopbackEndpointUrl('http://127.0.0.1:3101'), 'http://127.0.0.1:3101');
    assert.equal(validateLoopbackEndpointUrl('http://LOCALHOST:3102/'), 'http://localhost:3102');

    const badUrls = [
      'not-a-url',
      'https://127.0.0.1:3101',
      'http://169.254.169.254:80',
      'http://0.0.0.0:3101',
      'http://example.com:8080',
      'http://user:pass@127.0.0.1:3101',
      'http://127.0.0.1:3101/sub',
      'http://127.0.0.1:3101/?q=1',
      'http://127.0.0.1:3101/#frag',
      'http://127.0.0.1:0',
      'http://127.0.0.1:70000',
      'http://127.0.0.1',
    ];
    for (const bad of badUrls) {
      assert.throws(() => validateLoopbackEndpointUrl(bad), `Expected rejection for ${bad}`);
    }
  });

  it('persists endpoints atomically and skips corrupted/non-loopback records on load', () => {
    const dir = makeTmpDir();
    try {
      saveSiblingEndpoint(dir, 'tax-prep', 'http://127.0.0.1:3101');
      assert.equal(loadSiblingEndpoints(dir).get('tax-prep')?.baseUrl, 'http://127.0.0.1:3101');
      removeSiblingEndpoint(dir, 'tax-prep');
      assert.equal(loadSiblingEndpoints(dir).get('tax-prep'), undefined);

      writeFileSync(
        join(dir, 'sibling-endpoints.json'),
        JSON.stringify({
          schemaVersion: '1.0.0',
          updatedAt: new Date().toISOString(),
          endpoints: [
            { slug: 'payroll', baseUrl: 'http://evil.example:9000', updatedAt: '2026-12-26T00:00:00Z' },
            { slug: 'eforms', baseUrl: 'http://127.0.0.1:3105', updatedAt: '2026-12-26T00:00:00Z' },
            { slug: 'unknown', baseUrl: 'http://127.0.0.1:3109' },
          ],
        }),
      );
      const loaded = loadSiblingEndpoints(dir);
      assert.equal(loaded.has('payroll'), false);
      assert.equal(loaded.get('eforms')?.baseUrl, 'http://127.0.0.1:3105');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('parses /hub/<slug>/<subpath> safely and blocks traversal/malformed paths', () => {
    assert.deepEqual(parseHubProxyPath('/hub/tax-prep'), { slug: 'tax-prep', subPath: '/' });
    assert.deepEqual(parseHubProxyPath('/hub/tax-prep/api/status'), { slug: 'tax-prep', subPath: '/api/status' });
    assert.equal(parseHubProxyPath('/other/tax-prep'), null);
    assert.equal(parseHubProxyPath('/hub/unknown/'), null);
    assert.equal(parseHubProxyPath('/hub/tax-prep/../etc/passwd'), null);
    assert.equal(parseHubProxyPath('/hub/tax-prep/%2e%2e/secret'), null);
    assert.equal(parseHubProxyPath('/hub/tax-prep/%E0%A4%A'), null);
    assert.equal(parseHubProxyPath('/hub/tax-prep/foo\\bar'), null);
    assert.equal(parseHubProxyPath('/hub/tax-prep/a\0b'), null);
  });

  it('rewrites sibling HTML with <base href> idempotently and renders offline fallback', () => {
    const withHead = rewriteSiblingHtml('<html><head><title>T</title></head><body>Hi</body></html>', 'payroll');
    assert.ok(withHead.includes('<head><base href="/hub/payroll/"><title>T</title>'));
    assert.equal(rewriteSiblingHtml(withHead, 'payroll'), withHead);
    assert.equal(rewriteSiblingHtml('<div>NoHead</div>', 'eforms'), '<base href="/hub/eforms/"><div>NoHead</div>');
    const desc = getSiblingAppDescriptor('tax-prep')!;
    const offline = renderSiblingOfflinePage(desc, null, 'Not running');
    assert.ok(offline.includes('stax ui --port 3101'));
  });

  it('probes invalid URLs fail-closed without throwing', async () => {
    const res = await probeSiblingEndpoint('https://evil.example:443');
    assert.equal(res.reachable, false);
    assert.ok(res.error !== null);
  });

  it('reverse-proxies a live loopback sibling UI inside sa ui and enforces CSP/header stripping', async () => {
    const dir = makeTmpDir();
    const mock = await startMockSibling((url, method, body) => {
      if (url === '/echo' && method === 'POST') {
        return { status: 200, contentType: 'application/json', body: JSON.stringify({ echoed: body }) };
      }
      return {
        status: 200,
        contentType: 'text/html; charset=utf-8',
        body: '<!doctype html><html><head><title>Mock Tax Prep</title></head><body><h1>Tax Prep UI</h1></body></html>',
        extraHeaders: {
          'Set-Cookie': 'session=secret',
          'X-Frame-Options': 'DENY',
        },
      };
    });
    const ui = await startSaUiServer({ dir, dataDir: dir });
    try {
      const hubPage = await fetch(`${ui.url}/hub`);
      assert.equal(hubPage.status, 200);
      assert.ok((hubPage.headers.get('content-security-policy') ?? '').includes("frame-src 'self'"));
      assert.ok((await hubPage.text()).includes('Other Sovereign Suite modules'));

      const unconfigured = await fetch(`${ui.url}/hub/tax-prep/`);
      assert.equal(unconfigured.status, 503);
      assert.ok((await unconfigured.text()).includes('stax ui --port 3101'));

      const saveRes = await fetch(`${ui.url}/api/hub/siblings`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Sovereign-CSRF': ui.csrfToken },
        body: JSON.stringify({ slug: 'tax-prep', url: mock.url }),
      });
      assert.equal(saveRes.status, 200);

      const probeRes = await fetch(`${ui.url}/api/hub/siblings?probe=1`);
      assert.equal(probeRes.status, 200);
      const probeJson = (await probeRes.json()) as { siblings: Array<{ descriptor: { slug: string }; probe?: { reachable: boolean } }> };
      const taxEntry = probeJson.siblings.find((s) => s.descriptor.slug === 'tax-prep');
      assert.equal(taxEntry?.probe?.reachable, true);

      const proxied = await fetch(`${ui.url}/hub/tax-prep/`);
      assert.equal(proxied.status, 200);
      assert.equal(proxied.headers.get('set-cookie'), null);
      assert.equal(proxied.headers.get('x-frame-options'), 'SAMEORIGIN');
      const proxiedHtml = await proxied.text();
      assert.ok(proxiedHtml.includes('<base href="/hub/tax-prep/">'));
      assert.ok(proxiedHtml.includes('Tax Prep UI'));

      const postProxy = await fetch(`${ui.url}/hub/tax-prep/echo`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Sovereign-CSRF': ui.csrfToken },
        body: JSON.stringify({ hello: 'world' }),
      });
      assert.equal(postProxy.status, 200);
      assert.ok((await postProxy.text()).includes('world'));

      const badSlug = await fetch(`${ui.url}/hub/nonexistent/`);
      assert.equal(badSlug.status, 400);

      const entries = await listSiblingHubEntries(dir);
      assert.equal(entries.find((e) => e.descriptor.slug === 'tax-prep')?.configuredUrl, mock.url);
    } finally {
      await ui.close();
      await mock.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
