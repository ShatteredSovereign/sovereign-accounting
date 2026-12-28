import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { main } from '../../src/cli/main.ts';
import { Books } from '../../src/core/books.ts';
import { startSaUiServer } from '../../src/ui/server.ts';
import { postVia } from '../helpers.ts';

async function runCli(argv: string[]): Promise<{ code: number; out: string; err: string }> {
  let out = '';
  let err = '';
  const code = await main(argv, {
    out: (s) => { out += s; },
    err: (s) => { err += s; },
    interactive: false,
    prompt: () => Promise.resolve(''),
  });
  return { code, out, err };
}

function seedMessy(booksPath: string): void {
  const books = Books.create(booksPath, { name: 'Forensic CLI LLC' });
  books.addActor({ handle: 'alex', kind: 'human', displayName: 'Alex' });
  books.addActor({ handle: 'bot', kind: 'agent', displayName: 'Bot' });
  books.addAccount({ number: '1000', name: 'Cash', class: 'A' }, 'alex');
  books.addAccount({ number: '1500', name: 'Equipment', class: 'A' }, 'alex');
  books.addAccount({ number: '3000', name: 'Retained Earnings', class: 'E' }, 'alex');
  books.addAccount({ number: '4000', name: 'Sales', class: 'R' }, 'alex');
  books.addAccount({ number: '6300', name: 'Office Expense', class: 'X' }, 'alex');
  books.addAccount({ number: '6999', name: 'Uncategorized', class: 'X' }, 'alex');
  const srcPath = join(booksPath, '..', 'src.csv');
  writeFileSync(srcPath, 'synthetic\n');
  const src = books.addSource({ path: srcPath }, 'alex').displayNo;
  postVia(books, {
    date: '2025-01-01', memo: 'Opening', cites: [{ source: src }],
    lines: [{ account: '1000', amountCents: 500_000n }, { account: '3000', amountCents: -500_000n }],
  });
  postVia(books, {
    date: '2025-06-01', memo: 'Sales', cites: [{ source: src }],
    lines: [{ account: '1000', amountCents: 200_000n }, { account: '4000', amountCents: -200_000n }],
  });
  postVia(books, {
    date: '2026-03-01', memo: 'Laptop purchase', cites: [{ source: src }],
    lines: [{ account: '6300', amountCents: 450_000n }, { account: '1000', amountCents: -450_000n }],
  });
  postVia(books, {
    date: '2026-03-02', memo: 'Uncategorized', cites: [{ source: src }],
    lines: [{ account: '6999', amountCents: 150_000n }, { account: '1000', amountCents: -150_000n }],
  });
  books.close();
}

describe('forensic CLI and UI', () => {
  it('runs sa forensic scan --json and stages drafts without posting', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'sa-forensic-cli-'));
    const booksPath = join(dir, 'books.sqlite');
    try {
      seedMessy(booksPath);
      const scan = await runCli(['forensic', 'scan', '--books', booksPath, '--year', '2026', '--json']);
      assert.equal(scan.code, 0);
      const parsed = JSON.parse(scan.out) as { findingCount: number; findings: { kind: string }[] };
      assert.ok(parsed.findingCount >= 1);
      assert.ok(parsed.findings.some((f) => f.kind === 'expensed_capex' || f.kind === 'negative_cash' || f.kind === 're_break'));
      const draft = await runCli(['forensic', 'draft', '--books', booksPath, '--year', '2026', '--as', 'bot', '--json']);
      assert.equal(draft.code, 0);
      const drafted = JSON.parse(draft.out) as { posted: boolean; proposalIds: number[] };
      assert.equal(drafted.posted, false);
      const books = Books.open(booksPath);
      try {
        assert.ok(books.proposals('open').some((p) => p.entry.memo.includes('is_aje:true')));
        assert.ok(books.proposals('open').length >= 1);
      } finally {
        books.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('renders the Forensic GL Cleanup card and serves scan/draft APIs', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'sa-forensic-ui-'));
    const srv = await startSaUiServer({ dir, port: 0 });
    try {
      const setup = await fetch(`${srv.url}/api/setup`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-sovereign-csrf': srv.csrfToken, host: `127.0.0.1:${String(srv.port)}` },
        body: JSON.stringify({ tier: 'business', name: 'Forensic UI Co', ownerHandle: 'owner', ownerName: 'Owner', templateId: 'sole-prop-schedule-c' }),
      });
      assert.equal(setup.status, 201);
      const reports = await fetch(`${srv.url}/reports`, { headers: { host: `127.0.0.1:${String(srv.port)}` } });
      const html = await reports.text();
      assert.match(html, /Forensic GL Cleanup &amp; PBC/);
      assert.match(html, /btn-forensic-scan/);
      assert.match(html, /data-year="/);
      assert.match(html, /forensic-rounding/);
      assert.match(html, /sov-forensic-pre/);
      const scan = await fetch(`${srv.url}/api/forensic/scan?year=2026`, { headers: { host: `127.0.0.1:${String(srv.port)}` } });
      assert.equal(scan.status, 200);
      const bad = await fetch(`${srv.url}/api/forensic/scan?year=1800`, { headers: { host: `127.0.0.1:${String(srv.port)}` } });
      assert.equal(bad.status, 400);
      const draft = await fetch(`${srv.url}/api/forensic/draft-ajes`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-sovereign-csrf': srv.csrfToken, host: `127.0.0.1:${String(srv.port)}` },
        body: '{}',
      });
      assert.equal(draft.status, 200, await draft.text());
    } finally {
      await srv.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
