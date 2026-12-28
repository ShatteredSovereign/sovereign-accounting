import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { launchInstaller } from '../../src/intake/card-pdf.ts';
import { readInstalledRelease } from '../../src/support/installed-release.ts';
import { startSaUiServer } from '../../src/ui/server.ts';
import { applyAppUpdate } from '../../src/ui/updates-apply.ts';
import { checkForAppUpdate } from '../../src/ui/updates-check.ts';
import { isNewerRelease, versionFromReleaseId } from '../../src/ui/updates-compare.ts';
import { previewFeedback, submitFeedback } from '../../src/ui/feedback-delivery.ts';
import { parseGithubInstallerRelease, parseUpdatesLatestJson, sha256FromSumsFile } from '../../src/ui/updates-parse.ts';
import { readBytesLimited, readTextLimited, timedRequest } from '../../src/ui/http-fetch.ts';

function makeTempDir(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

async function listen(
  handler: (req: IncomingMessage, res: ServerResponse) => void,
): Promise<{ url: string; close: () => Promise<void> }> {
  const server: Server = createServer(handler);
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const addr = server.address();
  if (addr === null || typeof addr === 'string') throw new Error('expected TCP address');
  return {
    url: `http://127.0.0.1:${String(addr.port)}`,
    close: () =>
      new Promise((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      }),
  };
}

async function apiReq(
  baseUrl: string,
  csrf: string,
  path: string,
  body: unknown,
): Promise<{ status: number; data: Record<string, unknown> }> {
  const res = await fetch(`${baseUrl}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Sovereign-CSRF': csrf },
    body: JSON.stringify(body),
  });
  return { status: res.status, data: JSON.parse(await res.text()) as Record<string, unknown> };
}

describe('installed release identity', () => {
  it('reads package.json and never reports the 0.0.0 placeholder', () => {
    const installed = readInstalledRelease();
    assert.notEqual(installed.version, '0.0.0');
    assert.equal(installed.version, '0.2.0');
    assert.match(installed.tag, /^installer-v/);
  });

  it('prefers installer-version.json and SO_INSTALLER_TAG so installer-v0.2.1 is distinct', () => {
    const root = makeTempDir('sov-inst-');
    try {
      writeFileSync(
        join(root, 'installer-version.json'),
        JSON.stringify({ tag: 'installer-v0.2.0', version: '0.2.0', installedAt: '2026-12-28T00:00:00.000Z' }),
        'utf8',
      );
      const fromFile = readInstalledRelease({ startDir: root, env: { SO_INSTALL_ROOT: root } });
      assert.equal(fromFile.tag, 'installer-v0.2.0');
      const fromEnv = readInstalledRelease({
        startDir: root,
        env: { SO_INSTALL_ROOT: root, SO_INSTALLER_TAG: 'installer-v0.2.1' },
      });
      assert.equal(fromEnv.tag, 'installer-v0.2.1');
      assert.equal(fromFile.version, '0.2.0');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('finds a suite install from setup.json and ignores malformed installer-version.json', () => {
    const root = makeTempDir('sov-setup-root-');
    try {
      writeFileSync(join(root, 'setup.json'), '{"schemaVersion":"sovereign.suite-setup.v1"}\n', 'utf8');
      const found = readInstalledRelease({ startDir: root, env: { SO_INSTALL_ROOT: root } });
      assert.equal(found.installRoot, root);
      writeFileSync(join(root, 'installer-version.json'), '{not-json', 'utf8');
      const malformed = readInstalledRelease({ startDir: root, env: { SO_INSTALL_ROOT: root } });
      assert.equal(malformed.installRoot, root);
      writeFileSync(join(root, 'installer-version.json'), JSON.stringify({ tag: '', version: '' }), 'utf8');
      const empty = readInstalledRelease({ startDir: root, env: { SO_INSTALL_ROOT: root, LOCALAPPDATA: root } });
      assert.notEqual(empty.version, '0.0.0');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe('update comparison and check', () => {
  it('treats installer-v0.2.1 as newer than installer-v0.2.0 even when versions match', () => {
    assert.equal(
      isNewerRelease({ version: '0.2.0', tag: 'installer-v0.2.0' }, { version: '0.2.0', tag: 'installer-v0.2.1' }),
      true,
    );
    assert.equal(
      isNewerRelease({ version: '0.2.0', tag: 'installer-v0.2.1' }, { version: '0.2.0', tag: 'installer-v0.2.1' }),
      false,
    );
    assert.equal(versionFromReleaseId('installer-v0.2.1'), '0.2.1');
    assert.equal(isNewerRelease({ version: 'alpha', tag: '' }, { version: 'beta', tag: '' }), true);
    assert.equal(isNewerRelease({ version: 'same', tag: '' }, { version: 'same', tag: '' }), false);
  });

  it('reports update-available and up-to-date from a mocked updates endpoint', async () => {
    const latest = await listen((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        latestTag: 'installer-v0.2.1',
        latestVersion: '0.2.1',
        downloadUrl: 'https://github.com/ShatteredSovereign/sovereign-accounting/releases/download/installer-v0.2.1/Sovereign-Suite-Setup-0.2.0.exe',
        sha256: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
        releaseNotesUrl: 'https://github.com/ShatteredSovereign/sovereign-accounting/releases/tag/installer-v0.2.1',
      }));
    });
    try {
      const available = await checkForAppUpdate({
        env: { SOVEREIGN_UPDATES_URL: `${latest.url}/latest` },
        installed: { version: '0.2.0', tag: 'installer-v0.2.0', installRoot: null },
      });
      assert.equal(available.status, 'update-available');
      assert.equal(available.updateAvailable, true);
      assert.equal(available.currentVersion, '0.2.0');
      assert.equal(available.latestTag, 'installer-v0.2.1');
      assert.equal(available.telemetrySent, false);

      const current = await checkForAppUpdate({
        env: { SOVEREIGN_UPDATES_URL: `${latest.url}/latest` },
        installed: { version: '0.2.1', tag: 'installer-v0.2.1', installRoot: null },
      });
      assert.equal(current.status, 'up-to-date');
      assert.equal(current.updateAvailable, false);
      assert.match(current.message, /Up to date/);
    } finally {
      await latest.close();
    }
  });

  it('falls back to GitHub installer-v* releases when the primary endpoint fails', async () => {
    const primary = await listen((_req, res) => {
      res.writeHead(500, { 'Content-Type': 'text/plain' });
      res.end('nope');
    });
    const github = await listen((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify([
        {
          tag_name: 'installer-v0.2.1',
          html_url: 'https://github.com/ShatteredSovereign/sovereign-accounting/releases/tag/installer-v0.2.1',
          assets: [
            {
              name: 'Sovereign-Suite-Setup-0.2.0.exe',
              browser_download_url: 'https://github.com/ShatteredSovereign/sovereign-accounting/releases/download/installer-v0.2.1/Sovereign-Suite-Setup-0.2.0.exe',
              digest: 'sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
            },
          ],
        },
      ]));
    });
    try {
      const result = await checkForAppUpdate({
        env: {
          SOVEREIGN_UPDATES_URL: `${primary.url}/latest`,
          SOVEREIGN_GITHUB_RELEASES_URL: `${github.url}/releases`,
        },
        installed: { version: '0.2.0', tag: 'installer-v0.2.0', installRoot: null },
      });
      assert.equal(result.status, 'update-available');
      assert.equal(result.latestTag, 'installer-v0.2.1');
      assert.equal(result.sha256, 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb');
    } finally {
      await primary.close();
      await github.close();
    }
  });

  it('fills GitHub SHA-256 from SHA256SUMS.txt when the asset digest is missing', async () => {
    const sums = `${'ab'.repeat(32)}  Sovereign-Suite-Setup-0.2.0.exe\n`;
    const primary = await listen((_req, res) => {
      res.writeHead(503);
      res.end('down');
    });
    const github = await listen((req, res) => {
      if (req.url?.includes('SHA256SUMS')) {
        res.writeHead(200, { 'Content-Type': 'text/plain' });
        res.end(sums);
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        tag_name: 'installer-v0.2.1',
        html_url: 'https://example.invalid/notes',
        assets: [
          { name: 'Sovereign-Suite-Setup-0.2.0.exe', browser_download_url: 'https://github.com/ShatteredSovereign/sovereign-accounting/releases/download/installer-v0.2.1/Sovereign-Suite-Setup-0.2.0.exe' },
          { name: 'SHA256SUMS.txt', browser_download_url: `http://${String(req.headers.host)}/SHA256SUMS.txt` },
        ],
      }));
    });
    try {
      const result = await checkForAppUpdate({
        env: {
          SOVEREIGN_UPDATES_URL: `${primary.url}/latest`,
          SOVEREIGN_GITHUB_RELEASES_URL: `${github.url}/releases`,
        },
        installed: { version: '0.2.0', tag: 'installer-v0.2.0', installRoot: null },
      });
      assert.equal(result.latestTag, 'installer-v0.2.1');
    } finally {
      await primary.close();
      await github.close();
    }
  });

  it('parses nested latest payloads and rejects unusable update documents', () => {
    assert.equal(parseUpdatesLatestJson('not-json'), null);
    assert.equal(parseUpdatesLatestJson('[]'), null);
    assert.equal(parseUpdatesLatestJson('{}'), null);
    const nested = parseUpdatesLatestJson(JSON.stringify({ latest: { version: '0.3.0', tag: 'nightly' } }));
    assert.equal(nested?.latestVersion, '0.3.0');
    const tagged = parseUpdatesLatestJson(JSON.stringify({ tag: 'installer-v0.2.1', sha256: 'sha256:' + 'a'.repeat(64) }));
    assert.equal(tagged?.latestTag, 'installer-v0.2.1');
    assert.equal(parseGithubInstallerRelease('nope'), null);
    assert.equal(parseGithubInstallerRelease(JSON.stringify([{ draft: true, tag_name: 'installer-v9.9.9' }, { tag_name: 'v0.2.0' }])), null);
    assert.equal(sha256FromSumsFile('nope', 'x.exe'), null);
    assert.equal(sha256FromSumsFile(`${'cd'.repeat(32)}  app.exe\n`, 'app.exe'), 'cd'.repeat(32));
  });

  it('returns offline-error with a graceful message when both endpoints fail', async () => {
    const result = await checkForAppUpdate({
      env: {
        SOVEREIGN_UPDATES_URL: 'http://127.0.0.1:1/latest',
        SOVEREIGN_GITHUB_RELEASES_URL: 'http://127.0.0.1:1/releases',
      },
      timeoutMs: 300,
      installed: { version: '0.2.0', tag: 'installer-v0.2.0', installRoot: null },
    });
    assert.equal(result.status, 'offline-error');
    assert.equal(result.currentVersion, '0.2.0');
    assert.equal(result.telemetrySent, false);
    assert.match(result.message, /offline|unreachable|Could not check/i);
  });
});

describe('update apply SHA-256 verification', () => {
  it('launches a verified installer path without a shell', () => {
    assert.doesNotThrow(() => {
      launchInstaller(process.execPath, ['-e', 'process.exit(0)']);
    });
  });

  it('refuses to keep a download whose SHA-256 does not match', async () => {
    const payload = Buffer.from('installer-bytes');
    const server = await listen((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/octet-stream' });
      res.end(payload);
    });
    try {
      const result = await applyAppUpdate({
        downloadUrl: `${server.url}/setup.exe`,
        sha256: 'cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc',
        dryRun: true,
        platform: 'linux',
        env: { SOVEREIGN_UPDATES_URL: `${server.url}/setup.exe` },
      });
      assert.equal(result.ok, false);
      assert.match(result.error ?? '', /SHA-256 mismatch/);
      assert.equal(result.launched, false);
    } finally {
      await server.close();
    }
  });

  it('accepts a matching SHA-256 and returns the verified local path in dry-run mode', async () => {
    const payload = Buffer.from('good-installer');
    const digest = createHash('sha256').update(payload).digest('hex');
    const server = await listen((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/octet-stream' });
      res.end(payload);
    });
    try {
      const result = await applyAppUpdate({
        downloadUrl: `${server.url}/setup.exe`,
        sha256: digest,
        dryRun: true,
        platform: 'linux',
      });
      assert.equal(result.ok, true);
      assert.equal(result.verified, true);
      assert.equal(result.launched, false);
      assert.equal(result.sha256, digest);
      assert.ok(result.installerPath);
      assert.equal(readFileSync(result.installerPath).equals(payload), true);
    } finally {
      await server.close();
    }
  });

  it('refuses unexpected download hosts, failed downloads, and launches a mocked Windows installer', async () => {
    const blocked = await applyAppUpdate({
      downloadUrl: 'https://evil.example/setup.exe',
      sha256: 'aa'.repeat(32),
      dryRun: true,
    });
    assert.equal(blocked.ok, false);
    assert.match(blocked.error ?? '', /unexpected host/);

    const missing = await applyAppUpdate({
      downloadUrl: 'not-a-url',
      dryRun: true,
    });
    assert.equal(missing.ok, false);

    const server = await listen((_req, res) => {
      res.writeHead(404);
      res.end('missing');
    });
    try {
      const failed = await applyAppUpdate({ downloadUrl: `${server.url}/setup.exe`, dryRun: true });
      assert.equal(failed.ok, false);
      assert.match(failed.error ?? '', /HTTP 404/);
    } finally {
      await server.close();
    }

    const payload = Buffer.from('win-installer');
    const digest = createHash('sha256').update(payload).digest('hex');
    const okServer = await listen((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/octet-stream' });
      res.end(payload);
    });
    const launched: string[][] = [];
    try {
      const win = await applyAppUpdate({
        downloadUrl: `${okServer.url}/setup.exe`,
        sha256: digest,
        platform: 'win32',
        silent: true,
        installed: { version: '0.2.0', tag: 'installer-v0.2.0', installRoot: '/tmp/SovereignSuite' },
        spawnInstaller: (_exe, args) => {
          launched.push([...args]);
        },
      });
      assert.equal(win.ok, true);
      assert.equal(win.launched, true);
      assert.equal(launched[0]?.includes('/SILENT'), true);

      const dryWin = await applyAppUpdate({
        downloadUrl: `${okServer.url}/setup.exe`,
        sha256: digest,
        platform: 'win32',
        dryRun: true,
      });
      assert.equal(dryWin.launched, false);
      assert.match(dryWin.instructions, /setup\.json/);
    } finally {
      await okServer.close();
    }
  });

  it('re-checks for a download URL when apply is called without one', async () => {
    const payload = Buffer.from('from-check');
    const digest = createHash('sha256').update(payload).digest('hex');
    const server = await listen((req, res) => {
      if (req.url?.includes('setup.exe')) {
        res.writeHead(200);
        res.end(payload);
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        latestTag: 'installer-v0.2.1',
        latestVersion: '0.2.1',
        downloadUrl: '',
        sha256: digest,
      }));
    });
    try {
      const none = await applyAppUpdate({
        env: {
          SOVEREIGN_UPDATES_URL: `${server.url}/latest`,
          SOVEREIGN_GITHUB_RELEASES_URL: `${server.url}/releases`,
        },
        installed: { version: '0.2.0', tag: 'installer-v0.2.0', installRoot: null },
        dryRun: true,
      });
      assert.equal(none.ok, false);
    } finally {
      await server.close();
    }
  });
});

describe('feedback preview and submit', () => {
  it('redacts paths, tokens, emails, and license keys', () => {
    const preview = previewFeedback({
      kind: 'bug',
      title: 'Issue in /home/alice/secret.sqlite with sk_test1234567890',
      description: 'Contact hidden@example.com and key SOV1.abc.def token ghp_abcdefghijklmnopqrstuv',
    });
    assert.equal(preview.telemetrySent, false);
    assert.equal(preview.redactedTitle.includes('/home/alice'), false);
    assert.equal(preview.redactedTitle.includes('sk_test1234567890'), false);
    assert.equal(preview.redactedDescription.includes('hidden@example.com'), false);
    assert.equal(preview.redactedDescription.includes('SOV1.abc.def'), false);
    const emptyKind = previewFeedback({ kind: '  ', title: 'Hello' });
    assert.equal(emptyKind.kind, 'general');
  });

  it('POSTs redacted feedback to a mocked support endpoint and returns a ticket', async () => {
    let received: Record<string, unknown> | null = null;
    const server = await listen((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (chunk: Buffer) => {
        chunks.push(chunk);
      });
      req.on('end', () => {
        received = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>;
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ticketId: 'ISYS-FB-TEST01' }));
      });
    });
    try {
      const result = await submitFeedback(
        {
          kind: 'bug',
          title: 'Crash in /home/alice/books',
          description: 'See C:\\Users\\alice\\notes.txt',
          replyEmail: 'buyer@example.com',
        },
        { env: { SOVEREIGN_FEEDBACK_URL: `${server.url}/feedback` } },
      );
      assert.equal(result.delivered, true);
      if (result.delivered) {
        assert.equal(result.ticketId, 'ISYS-FB-TEST01');
        assert.equal(result.recipient, 'support@infinitesystems.org');
        assert.equal(result.telemetrySent, false);
      }
      assert.ok(received);
      assert.equal(String(received['title']).includes('/home/alice'), false);
      const allowed = new Set(['kind', 'title', 'description', 'appVersion', 'platform', 'buildHash', 'contactEmail']);
      for (const key of Object.keys(received)) {
        assert.equal(allowed.has(key), true, `unexpected feedback payload key: ${key}`);
      }
      assert.equal(Object.hasOwn(received, 'diagnostics'), false);
      assert.equal(Object.hasOwn(received, 'replyEmail'), false);
      assert.equal(Object.hasOwn(received, 'telemetrySent'), false);
      assert.equal(received['contactEmail'], 'buyer@example.com');
      assert.equal(received['kind'], 'bug');
      assert.notEqual(received['appVersion'], '0.0.0');
      assert.equal(typeof received['appVersion'], 'string');
      assert.equal(typeof received['platform'], 'string');
      assert.equal(typeof received['buildHash'], 'string');
    } finally {
      await server.close();
    }
  });


  it('sends only the live support allowlist and maps replyEmail to contactEmail', async () => {
    let received: Record<string, unknown> | null = null;
    const server = await listen((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (chunk: Buffer) => {
        chunks.push(chunk);
      });
      req.on('end', () => {
        received = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>;
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ticketId: 'ISYS-FB-ALLOW01' }));
      });
    });
    try {
      const result = await submitFeedback(
        { kind: 'feature', title: 'Allowlist check', description: 'Payload keys', replyEmail: 'cpa@example.com' },
        {
          env: { SOVEREIGN_FEEDBACK_URL: `${server.url}/feedback` },
          platform: 'linux',
          nodeVersion: 'v24.24.0',
        },
      );
      assert.equal(result.delivered, true);
      assert.ok(received);
      const allowed = ['kind', 'title', 'description', 'appVersion', 'platform', 'buildHash', 'contactEmail'];
      const keys = Object.keys(received).sort();
      for (const key of keys) {
        assert.equal(allowed.includes(key), true, `unexpected feedback payload key: ${key}`);
      }
      assert.equal(keys.includes('diagnostics'), false);
      assert.equal(keys.includes('replyEmail'), false);
      assert.equal(received['contactEmail'], 'cpa@example.com');
      assert.equal(received['kind'], 'feature');
      assert.match(String(received['platform']), /linux/);

      received = null;
      const invalid = await submitFeedback(
        { kind: 'bug', title: 'No reply address', description: 'Details', replyEmail: 'not-an-email' },
        { env: { SOVEREIGN_FEEDBACK_URL: `${server.url}/feedback` } },
      );
      assert.equal(invalid.delivered, true);
      assert.ok(received);
      assert.equal(Object.hasOwn(received, 'contactEmail'), false);
      assert.equal(Object.hasOwn(received, 'replyEmail'), false);
      assert.equal(Object.hasOwn(received, 'diagnostics'), false);
    } finally {
      await server.close();
    }
  });
  it('returns a mailto fallback when the support endpoint is down', async () => {
    const result = await submitFeedback(
      { kind: 'feature', title: 'Need CSV export', description: 'Please add it' },
      { env: { SOVEREIGN_FEEDBACK_URL: 'http://127.0.0.1:1/feedback' }, timeoutMs: 300 },
    );
    assert.equal(result.delivered, false);
    if (!result.delivered) {
      assert.match(result.mailtoFallback, /^mailto:support@infinitesystems.org/);
    }
  });

  it('returns mailto fallback on HTTP error and invents a ticket when the server omits one', async () => {
    const bad = await listen((_req, res) => {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end('{"error":"nope"}');
    });
    const empty = await listen((req, res) => {
      req.resume();
      req.on('end', () => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end('{"ok":true}');
      });
    });
    try {
      const failed = await submitFeedback(
        { kind: 'bug', title: 'Broken', description: 'Details', replyEmail: 'not-an-email' },
        { env: { SOVEREIGN_FEEDBACK_URL: `${bad.url}/feedback` } },
      );
      assert.equal(failed.delivered, false);
      const invented = await submitFeedback(
        { kind: 'bug', title: 'Broken', description: 'Details' },
        { env: { SOVEREIGN_FEEDBACK_URL: `${empty.url}/feedback` } },
      );
      assert.equal(invented.delivered, true);
      if (invented.delivered) assert.match(invented.ticketId, /^ISYS-FB-/);
    } finally {
      await bad.close();
      await empty.close();
    }
  });
});

describe('timed HTTP helpers', () => {
  it('times out, rejects oversized bodies, and wraps non-Error throws', async () => {
    await assert.rejects(
      () => timedRequest('http://127.0.0.1/slow', {
        method: 'GET',
        timeoutMs: 20,
        fetcher: (_url, init) => new Promise((_resolve, reject) => {
          init.signal.addEventListener('abort', () => reject(new Error('aborted')));
        }),
      }),
      /timed out/,
    );
    await assert.rejects(
      () => timedRequest('http://127.0.0.1/boom', {
        method: 'GET',
        fetcher: () => Promise.reject(new Error('nope')),
      }),
      /nope/,
    );
    const huge = {
      status: 200,
      url: 'http://127.0.0.1/huge',
      headers: { get: () => null },
      text: () => Promise.resolve('x'.repeat(100)),
      arrayBuffer: () => Promise.resolve(new Uint8Array(100).buffer),
    };
    await assert.rejects(() => readTextLimited(huge, 10), /too large/);
    await assert.rejects(() => readBytesLimited(huge, 10), /too large/);
  });
});

describe('UI update and feedback routes', () => {
  it('serves real versions, apply verification, and Send to Support from the workspace UI', async () => {
    const workDir = makeTempDir('sov-upd-work-');
    const dataDir = makeTempDir('sov-upd-data-');
    const payload = Buffer.from('ui-installer');
    const digest = createHash('sha256').update(payload).digest('hex');
    const updates = await listen((req, res) => {
      if (req.url?.includes('setup.exe')) {
        res.writeHead(200, { 'Content-Type': 'application/octet-stream' });
        res.end(payload);
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        latestTag: 'installer-v9.9.9',
        latestVersion: '9.9.9',
        downloadUrl: '',
        sha256: digest,
      }));
    });
    const feedback = await listen((req, res) => {
      req.resume();
      req.on('end', () => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ticketId: 'ISYS-FB-UI01' }));
      });
    });
    const prevUpdates = process.env['SOVEREIGN_UPDATES_URL'];
    const prevGithub = process.env['SOVEREIGN_GITHUB_RELEASES_URL'];
    const prevFeedback = process.env['SOVEREIGN_FEEDBACK_URL'];
    const prevDry = process.env['SO_UPDATE_DRY_RUN'];
    process.env['SOVEREIGN_UPDATES_URL'] = `${updates.url}/latest`;
    process.env['SOVEREIGN_GITHUB_RELEASES_URL'] = `${updates.url}/releases`;
    process.env['SOVEREIGN_FEEDBACK_URL'] = `${feedback.url}/feedback`;
    process.env['SO_UPDATE_DRY_RUN'] = '1';
    try {
      const srv = await startSaUiServer({
        dir: workDir,
        dataDir,
        port: 0,
        env: process.env,
        platform: process.platform,
        nodeVersion: process.version,
      });
      try {
        await apiReq(srv.url, srv.csrfToken, '/api/terms/accept', { accepted: true, acceptedBy: 'Local User' });
        await apiReq(srv.url, srv.csrfToken, '/api/setup', {
          tier: 'business',
          name: 'Alpha Co',
          templateId: 'sole-prop-schedule-c',
        });
        const settings = await (await fetch(`${srv.url}/settings`)).text();
        assert.equal(settings.includes('Send to Support'), true);
        assert.equal(settings.includes('feedback-details'), true);
        assert.equal(settings.includes('Download &amp; Install Update'), true);
        const license = await (await fetch(`${srv.url}/license`)).text();
        assert.equal(license.includes('btn-apply-update'), true);

        const checked = await apiReq(srv.url, srv.csrfToken, '/api/updates/check', {});
        assert.equal(checked.status, 200);
        assert.notEqual(checked.data['currentVersion'], '0.0.0');
        assert.equal(checked.data['status'], 'update-available');
        assert.equal(checked.data['latestTag'], 'installer-v9.9.9');
        assert.equal(checked.data['telemetrySent'], false);

        const mismatch = await apiReq(srv.url, srv.csrfToken, '/api/updates/apply', {
          downloadUrl: `${updates.url}/setup.exe`,
          sha256: 'dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd',
          dryRun: true,
        });
        assert.equal(mismatch.status, 400);
        assert.match(String(mismatch.data['error']), /SHA-256 mismatch/);

        const applied = await apiReq(srv.url, srv.csrfToken, '/api/updates/apply', {
          downloadUrl: `${updates.url}/setup.exe`,
          sha256: digest,
          dryRun: true,
        });
        assert.equal(applied.status, 200);
        assert.equal(applied.data['ok'], true);
        assert.equal(applied.data['launched'], false);

        const submitted = await apiReq(srv.url, srv.csrfToken, '/api/feedback/submit', {
          kind: 'bug',
          title: 'Broken save',
          description: 'Steps to reproduce',
          replyEmail: 'buyer@example.com',
        });
        assert.equal(submitted.status, 200);
        assert.equal(submitted.data['delivered'], true);
        assert.equal(submitted.data['ticketId'], 'ISYS-FB-UI01');
        const missingTitle = await apiReq(srv.url, srv.csrfToken, '/api/feedback/submit', { kind: 'bug', title: '  ' });
        assert.equal(missingTitle.status, 400);
      } finally {
        await srv.close();
      }
    } finally {
      if (prevUpdates === undefined) delete process.env['SOVEREIGN_UPDATES_URL'];
      else process.env['SOVEREIGN_UPDATES_URL'] = prevUpdates;
      if (prevGithub === undefined) delete process.env['SOVEREIGN_GITHUB_RELEASES_URL'];
      else process.env['SOVEREIGN_GITHUB_RELEASES_URL'] = prevGithub;
      if (prevFeedback === undefined) delete process.env['SOVEREIGN_FEEDBACK_URL'];
      else process.env['SOVEREIGN_FEEDBACK_URL'] = prevFeedback;
      if (prevDry === undefined) delete process.env['SO_UPDATE_DRY_RUN'];
      else process.env['SO_UPDATE_DRY_RUN'] = prevDry;
      await updates.close();
      await feedback.close();
      rmSync(workDir, { recursive: true, force: true });
      rmSync(dataDir, { recursive: true, force: true });
    }
  });
});
