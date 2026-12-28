import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { Books } from '../../src/core/index.ts';
import { BUNDLED_TERMS_TEXT } from '../../src/compliance/terms.ts';
import { startSaUiServer, type SaUiServerHandle } from '../../src/ui/index.ts';

const dirs: string[] = [];
function makeTmp(): string {
  const d = mkdtempSync(join(tmpdir(), 'sa-period-close-ui-'));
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
}): Promise<{ readonly status: number; readonly body: string }> {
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
        res.on('end', () => {
          resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8') });
        });
      },
    );
    req.on('error', reject);
    if (input.body !== undefined) req.write(input.body);
    req.end();
  });
}

function headersFor(srv: SaUiServerHandle): Record<string, string> {
  return {
    Host: `127.0.0.1:${String(srv.port)}`,
    Origin: `http://127.0.0.1:${String(srv.port)}`,
    'Content-Type': 'application/json',
    'X-Sovereign-CSRF': srv.csrfToken,
  };
}

async function setupBooks(srv: SaUiServerHandle): Promise<void> {
  const setup = await rawHttp({
    port: srv.port,
    path: '/api/setup',
    method: 'POST',
    headers: headersFor(srv),
    body: JSON.stringify({
      tier: 'business',
      name: 'Period Close Co',
      ownerHandle: 'pat',
      ownerName: 'Pat Owner',
      templateId: 'sole-prop-schedule-c',
    }),
  });
  assert.equal(setup.status, 201, setup.body);
}

function postLateEntry(booksPath: string, memo: string): void {
  const books = Books.open(booksPath);
  try {
    books.addActor({ handle: 'bot', kind: 'agent', displayName: 'Helper' }, 'pat');
    const file = join(booksPath, '..', 'late.csv');
    writeFileSync(file, 'date,description,amount\n2025-12-31,Late rent,-250.00\n');
    const src = books.addSource({ path: file }, 'pat').displayNo;
    const proposed = books.propose({
      date: '2025-12-31',
      memo,
      confirmBackdate: true,
      lines: [{ account: '6100', amountCents: 25_000n }, { account: '1000', amountCents: -25_000n }],
      cites: [{ source: src }],
    }, 'bot');
    const ref = `proposal:${String(proposed.id)}`;
    books.sign({ subject: ref, role: 'approver', statement: 'ok', contentHash: books.subject(ref).contentHash }, 'pat');
    books.post(proposed.id, 'pat');
  } finally {
    books.close();
  }
}

describe('Period Close UI screen and APIs', () => {
  it('renders the open Period Close screen, runs exceptions, locks, and reopens', async () => {
    const dir = makeTmp();
    const srv = await startSaUiServer({ dir, port: 0 });
    try {
      await setupBooks(srv);
      const openPage = await rawHttp({ port: srv.port, path: '/period-close', headers: { Host: `127.0.0.1:${String(srv.port)}` } });
      assert.equal(openPage.status, 200);
      assert.match(openPage.body, /data-testid="period-close-screen"/);
      assert.match(openPage.body, /data-lock-state="open"/);
      assert.match(openPage.body, /Nothing closes automatically on January 1/);
      assert.match(openPage.body, /Period Close/);
      assert.doesNotMatch(openPage.body, /AS-IS MIT LICENSE/);
      assert.match(BUNDLED_TERMS_TEXT, /Infinite Systems Source-Available License 1.0/);

      const booksPath = srv.session.activeBooksPath;
      assert.ok(booksPath);
      postLateEntry(booksPath, 'Late December rent');

      const exceptionPage = await rawHttp({
        port: srv.port,
        path: '/period-close?through=2025-12-31',
        headers: { Host: `127.0.0.1:${String(srv.port)}` },
      });
      assert.equal(exceptionPage.status, 200);
      assert.match(exceptionPage.body, /data-testid="period-close-late-table"/);
      assert.match(exceptionPage.body, /2025-12-31/);
      assert.match(exceptionPage.body, /close blocker/);

      const refused = await rawHttp({
        port: srv.port,
        path: '/api/period-close/lock',
        method: 'POST',
        headers: headersFor(srv),
        body: JSON.stringify({ throughDate: '2025-12-31', reason: 'Year-end close' }),
      });
      assert.equal(refused.status, 400);
      assert.match(refused.body, /acknowledge/);

      const locked = await rawHttp({
        port: srv.port,
        path: '/api/period-close/lock',
        method: 'POST',
        headers: headersFor(srv),
        body: JSON.stringify({ throughDate: '2025-12-31', reason: 'Year-end close', acknowledgeExceptions: true }),
      });
      assert.equal(locked.status, 200, locked.body);
      const lockedJson = JSON.parse(locked.body) as { closedThrough: string; history: { seatId: string | null; by: string; reason: string }[] };
      assert.equal(lockedJson.closedThrough, '2025-12-31');
      assert.equal(lockedJson.history[0]?.by, 'pat');
      assert.equal(lockedJson.history[0]?.seatId, 'owner');
      assert.equal(lockedJson.history[0]?.reason, 'Year-end close');

      const lockedPage = await rawHttp({ port: srv.port, path: '/period-close', headers: { Host: `127.0.0.1:${String(srv.port)}` } });
      assert.match(lockedPage.body, /data-lock-state="locked"/);
      assert.match(lockedPage.body, /LOCKED THROUGH 2025-12-31/);
      assert.match(lockedPage.body, /Year-end close/);

      const reopened = await rawHttp({
        port: srv.port,
        path: '/api/period-close/reopen',
        method: 'POST',
        headers: headersFor(srv),
        body: JSON.stringify({ reason: 'Need one more adjusting entry', newClosedThrough: '' }),
      });
      assert.equal(reopened.status, 200, reopened.body);
      const csv = await rawHttp({
        port: srv.port,
        path: '/api/period-close/exceptions.csv?through=2025-12-31',
        headers: { Host: `127.0.0.1:${String(srv.port)}` },
      });
      assert.equal(csv.status, 200);
      assert.match(csv.body, /late_backdate/);
    } finally {
      await srv.close();
    }
  });

  it('covers review JSON, missing books, bad bodies, and unknown period-close routes', async () => {
    const dir = makeTmp();
    const srv = await startSaUiServer({ dir, port: 0 });
    try {
      const host = { Host: `127.0.0.1:${String(srv.port)}` };
      const noBooksReview = await rawHttp({ port: srv.port, path: '/api/period-close/review', headers: host });
      assert.equal(noBooksReview.status, 400);
      const noBooksCsv = await rawHttp({ port: srv.port, path: '/api/period-close/exceptions.csv', headers: host });
      assert.equal(noBooksCsv.status, 400);
      const noBooksLock = await rawHttp({
        port: srv.port, path: '/api/period-close/lock', method: 'POST', headers: headersFor(srv),
        body: JSON.stringify({ throughDate: '2026-01-31', reason: 'January close' }),
      });
      assert.equal(noBooksLock.status, 400);
      const noBooksReopen = await rawHttp({
        port: srv.port, path: '/api/period-close/reopen', method: 'POST', headers: headersFor(srv),
        body: JSON.stringify({ reason: 'Need work' }),
      });
      assert.equal(noBooksReopen.status, 400);

      await setupBooks(srv);
      const review = await rawHttp({ port: srv.port, path: '/api/period-close/review', headers: host });
      assert.equal(review.status, 200, review.body);
      assert.match(review.body, /"autoRollover":false/);
      const reviewThrough = await rawHttp({
        port: srv.port, path: '/api/period-close/review?through=2026-01-31', headers: host,
      });
      assert.equal(reviewThrough.status, 200, reviewThrough.body);
      const badReview = await rawHttp({
        port: srv.port, path: '/api/period-close/review?through=not-a-date', headers: host,
      });
      assert.equal(badReview.status, 400);
      const badCsv = await rawHttp({
        port: srv.port, path: '/api/period-close/exceptions.csv?through=not-a-date', headers: host,
      });
      assert.equal(badCsv.status, 400);
      const csvDefault = await rawHttp({ port: srv.port, path: '/api/period-close/exceptions.csv', headers: host });
      assert.equal(csvDefault.status, 200);

      const badLockJson = await rawHttp({
        port: srv.port, path: '/api/period-close/lock', method: 'POST', headers: headersFor(srv), body: '{',
      });
      assert.equal(badLockJson.status, 400);
      const missingThrough = await rawHttp({
        port: srv.port, path: '/api/period-close/lock', method: 'POST', headers: headersFor(srv),
        body: JSON.stringify({ reason: 'January close' }),
      });
      assert.equal(missingThrough.status, 400);

      const locked = await rawHttp({
        port: srv.port, path: '/api/period-close/lock', method: 'POST', headers: headersFor(srv),
        body: JSON.stringify({ throughDate: '2026-01-31', reason: 'January close', as: 'pat' }),
      });
      assert.equal(locked.status, 200, locked.body);

      const badReopenJson = await rawHttp({
        port: srv.port, path: '/api/period-close/reopen', method: 'POST', headers: headersFor(srv), body: '{',
      });
      assert.equal(badReopenJson.status, 400);
      const reopenedPartial = await rawHttp({
        port: srv.port, path: '/api/period-close/reopen', method: 'POST', headers: headersFor(srv),
        body: JSON.stringify({ reason: 'Need December open', newClosedThrough: '2025-12-31', as: 'pat' }),
      });
      assert.equal(reopenedPartial.status, 200, reopenedPartial.body);

      const unknown = await rawHttp({ port: srv.port, path: '/api/period-close/unknown', headers: host });
      assert.equal(unknown.status, 404);
    } finally {
      await srv.close();
    }
  });
});
