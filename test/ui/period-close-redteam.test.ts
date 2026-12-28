import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { Books } from '../../src/core/index.ts';
import { startSaUiServer, type SaUiServerHandle } from '../../src/ui/index.ts';

const dirs: string[] = [];
function makeTmp(): string {
  const d = mkdtempSync(join(tmpdir(), 'sa-period-close-rt-'));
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

function headersFor(srv: SaUiServerHandle, csrf = true): Record<string, string> {
  return {
    Host: `127.0.0.1:${String(srv.port)}`,
    Origin: `http://127.0.0.1:${String(srv.port)}`,
    'Content-Type': 'application/json',
    ...(csrf ? { 'X-Sovereign-CSRF': srv.csrfToken } : {}),
  };
}

describe('Period Close adversarial guards', () => {
  it('refuses empty reasons, agent lockers, missing CSRF, backwards close, and formula CSV injection', async () => {
    const dir = makeTmp();
    const srv = await startSaUiServer({ dir, port: 0 });
    try {
      const setup = await rawHttp({
        port: srv.port,
        path: '/api/setup',
        method: 'POST',
        headers: headersFor(srv),
        body: JSON.stringify({
          tier: 'business',
          name: 'Redteam Close Co',
          ownerHandle: 'pat',
          ownerName: 'Pat Owner',
          templateId: 'sole-prop-schedule-c',
        }),
      });
      assert.equal(setup.status, 201, setup.body);
      const booksPath = srv.session.activeBooksPath;
      assert.ok(booksPath);

      const empty = await rawHttp({
        port: srv.port,
        path: '/api/period-close/lock',
        method: 'POST',
        headers: headersFor(srv),
        body: JSON.stringify({ throughDate: '2026-01-31', reason: '   ' }),
      });
      assert.equal(empty.status, 400);

      const noCsrf = await rawHttp({
        port: srv.port,
        path: '/api/period-close/lock',
        method: 'POST',
        headers: headersFor(srv, false),
        body: JSON.stringify({ throughDate: '2026-01-31', reason: 'January close', acknowledgeExceptions: true }),
      });
      assert.equal(noCsrf.status, 403);

      const books = Books.open(booksPath);
      try {
        books.addActor({ handle: 'bot', kind: 'agent', displayName: 'Helper' }, 'pat');
        assert.throws(
          () => books.closePeriod({ throughDate: '2026-01-31', reason: 'bot close', seatId: 'owner' }, 'bot'),
          /not human/,
        );
        const file = join(dir, 'formula.csv');
        writeFileSync(file, 'date,description,amount\n2026-01-03,Office,-10.00\n');
        const src = books.addSource({ path: file }, 'pat').displayNo;
        const proposed = books.propose({
          date: '2026-01-03',
          memo: '=1+1',
          lines: [{ account: '6300', amountCents: 1_000n }, { account: '1000', amountCents: -1_000n }],
          cites: [{ source: src }],
        }, 'bot');
        const ref = `proposal:${String(proposed.id)}`;
        books.sign({ subject: ref, role: 'approver', statement: 'ok', contentHash: books.subject(ref).contentHash }, 'pat');
        books.post(proposed.id, 'pat');
      } finally {
        books.close();
      }

      const locked = await rawHttp({
        port: srv.port,
        path: '/api/period-close/lock',
        method: 'POST',
        headers: headersFor(srv),
        body: JSON.stringify({ throughDate: '2026-01-31', reason: 'January close', acknowledgeExceptions: true }),
      });
      assert.equal(locked.status, 200, locked.body);

      const backwards = await rawHttp({
        port: srv.port,
        path: '/api/period-close/lock',
        method: 'POST',
        headers: headersFor(srv),
        body: JSON.stringify({ throughDate: '2025-12-31', reason: 'Move backwards', acknowledgeExceptions: true }),
      });
      assert.equal(backwards.status, 400);
      assert.match(backwards.body, /reopenPeriod|backwards/);

      const reopenEmpty = await rawHttp({
        port: srv.port,
        path: '/api/period-close/reopen',
        method: 'POST',
        headers: headersFor(srv),
        body: JSON.stringify({ reason: '' }),
      });
      assert.equal(reopenEmpty.status, 400);

      const csv = await rawHttp({
        port: srv.port,
        path: '/api/period-close/exceptions.csv?through=2026-01-31',
        headers: { Host: `127.0.0.1:${String(srv.port)}` },
      });
      assert.equal(csv.status, 200);
      assert.doesNotMatch(csv.body, /(^|,)=1\+1/m);

      const payload = '<SCRIPT>alert(1)</SCRIPT>';
      const xss = await rawHttp({
        port: srv.port,
        path: `/period-close?through=${encodeURIComponent(payload)}`,
        headers: { Host: `127.0.0.1:${String(srv.port)}` },
      });
      assert.equal(xss.status, 200);
      assert.match(xss.body, /look like|calendar date|throughDate/);
      assert.doesNotMatch(xss.body, /<script>alert\(1\)<\/script>/i);
      assert.equal(xss.body.includes(payload), false);
      assert.doesNotMatch(xss.body, /<SCRIPT>alert\(1\)<\/SCRIPT>/);
    } finally {
      await srv.close();
    }
  });
});
