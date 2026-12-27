import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { main, type Io } from '../../src/cli/main.ts';
import { viewCommand } from '../../src/cli/viewerCli.ts';
import { Books } from '../../src/core/books.ts';
import {
  VIEWER_CSP,
  buildStaticViewerHtml,
  checkHtmlLinks,
  escapeHtml,
  startLoopbackViewer,
} from '../../src/viewer/index.ts';

const dirs: string[] = [];
function makeTmp(): string {
  const d = mkdtempSync(join(tmpdir(), 'sa-viewer-p2-'));
  dirs.push(d);
  return d;
}

afterEach(() => {
  while (dirs.length > 0) {
    const d = dirs.pop();
    if (d !== undefined) rmSync(d, { recursive: true, force: true });
  }
});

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

function seedHostileBooks(dir: string): Books {
  const booksPath = join(dir, 'books.sqlite');
  const b = Books.create(booksPath, { name: 'Acme <script>alert(1)</script> Co' });
  b.addActor({ handle: 'tyler', kind: 'human', displayName: 'Tyler' });
  b.addAccount({ number: '1000', name: 'Checking <img src=x onerror=alert(1)>', class: 'A' }, 'tyler');
  b.addAccount({ number: '4000', name: 'Revenue " onmouseover="alert(1)', class: 'R' }, 'tyler');
  b.addAccount({ number: '5000', name: 'Office Expense', class: 'X' }, 'tyler');

  const csvPath = join(dir, 'bank.csv');
  writeFileSync(csvPath, 'date,desc,amt\n2026-04-01,<script>evil()</script>,500.00\n2026-04-02,Paper,-100.00\n');
  const src = b.addSource({ path: csvPath }, 'tyler');

  const p1 = b.propose(
    {
      date: '2026-04-01',
      kind: 'adjusting',
      memo: 'Deposit <script>alert("xss")</script>',
      lines: [
        { account: '1000', amountCents: 50_000n },
        { account: '4000', amountCents: -50_000n },
      ],
      cites: [{ source: src.displayNo, line: 2, quote: '2026-04-01,<script>evil()</script>,500.00' }],
    },
    'tyler',
  );
  b.sign({ subject: `proposal:${p1.id}`, role: 'approver', statement: 'approved', contentHash: p1.contentHash }, 'tyler');
  b.post(p1.id, 'tyler');

  b.propose(
    {
      date: '2026-04-02',
      kind: 'book',
      memo: 'Open proposal javascript:alert(1)',
      lines: [
        { account: '5000', amountCents: 10_000n, memo: 'uncategorised' },
        { account: '1000', amountCents: -10_000n },
      ],
      cites: [{ source: src.displayNo, line: 3, quote: '2026-04-02,Paper,-100.00' }],
    },
    'tyler',
  );
  return b;
}

describe('P2 loopback read-only local HTML viewer (ADR 0010)', () => {
  it('renders all sections with zero broken internal links and blocks XSS red-team payloads', () => {
    const dir = makeTmp();
    const b = seedHostileBooks(dir);
    const html = buildStaticViewerHtml(b);
    b.close();

    // Automated ADR 0010 link check
    const links = checkHtmlLinks(html);
    assert.equal(links.ok, true, JSON.stringify(links));
    assert.ok(links.totalLinks >= 15);
    assert.deepEqual(links.brokenAnchors, []);
    assert.deepEqual(links.forbiddenLinks, []);

    // Strict CSP & zero unescaped XSS tags
    assert.equal(html.includes(escapeHtml(VIEWER_CSP)), true);
    assert.equal(html.includes('<script>'), false);
    assert.equal(html.includes('<img src=x'), false);
    assert.equal(html.includes('onmouseover="alert'), false);
    assert.equal(html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'), true);
    assert.equal(html.includes('class="src-line cited"'), true);

    // Link checker catches broken and forbidden links
    const bad = checkHtmlLinks('<a href="#missing">x</a><a href="https://evil.example">y</a>');
    assert.equal(bad.ok, false);
    assert.deepEqual(bad.brokenAnchors, ['#missing']);
    assert.deepEqual(bad.forbiddenLinks, ['https://evil.example']);
  });

  it('enforces strict 127.0.0.1 loopback bind, read-only GET/HEAD, and security headers', async () => {
    const dir = makeTmp();
    const b = seedHostileBooks(dir);
    try {
      await assert.rejects(() => startLoopbackViewer(b, { host: '0.0.0.0' }), /127.0.0.1/);
      await assert.rejects(() => startLoopbackViewer(b, { host: '::' }), /127.0.0.1/);
      await assert.rejects(() => startLoopbackViewer(b, { port: 70000 }), /port/);

      const handle = await startLoopbackViewer(b, { port: 0 });
      try {
        const res = await fetch(handle.url);
        assert.equal(res.status, 200);
        assert.equal(res.headers.get('content-security-policy'), VIEWER_CSP);
        assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
        assert.equal(res.headers.get('x-frame-options'), 'DENY');
        const body = await res.text();
        assert.equal(checkHtmlLinks(body).ok, true);

        const health = await fetch(`${handle.url}health`);
        assert.equal(health.status, 200);
        assert.equal(await health.text(), '{"ok":true}');

        const postRes = await fetch(handle.url, { method: 'POST' });
        assert.equal(postRes.status, 405);

        const missing = await fetch(`${handle.url}does-not-exist`);
        assert.equal(missing.status, 404);
      } finally {
        await handle.close();
      }
    } finally {
      b.close();
    }
  });

  it('runs sa view CLI both for static --out export and loopback server shutdown', async () => {
    const dir = makeTmp();
    const b = seedHostileBooks(dir);
    const booksPath = join(dir, 'books.sqlite');
    const outHtml = join(dir, 'viewer.html');
    b.close();

    const cap1 = captureIo();
    const code1 = await main(['view', '--out', outHtml, '--books', booksPath], cap1.io);
    assert.equal(code1, 0);
    assert.equal(checkHtmlLinks(readFileSync(outHtml, 'utf8')).ok, true);

    const b2 = Books.open(booksPath);
    const cap2 = captureIo();
    const ac = new AbortController();
    const reactiveIo: Io = {
      ...cap2.io,
      out: (s) => {
        cap2.out.push(s);
        ac.abort();
      },
    };
    const code2 = await viewCommand(
      { books: b2, args: [], opts: { books: booksPath, json: false, port: '0' }, io: reactiveIo, readFile: () => '' },
      ac.signal,
    );
    b2.close();
    assert.equal(code2, 0);
    assert.equal(cap2.out.join('\n').includes('http://127.0.0.1:'), true);
    assert.equal(cap2.out.join('\n').includes('Interactive workspace listening'), true);
  });
});
