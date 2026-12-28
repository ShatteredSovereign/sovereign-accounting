import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { main } from '../../src/cli/main.ts';
import { Books } from '../../src/core/books.ts';
import { buildPbcQuestions } from '../../src/workpapers/forensic-pbc.ts';
import { detectAbnormalSigns } from '../../src/workpapers/forensic-offset.ts';
import { stageForensicAjeProposals } from '../../src/workpapers/forensic-aje.ts';
import { runForensicScan } from '../../src/workpapers/forensic-scan.ts';
import { startSaUiServer } from '../../src/ui/server.ts';
import { postVia, tempDir } from '../helpers.ts';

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

function booksWithSigns(): Books {
  const dir = tempDir();
  const books = Books.create(join(dir, 'books.sqlite'), { name: 'Sign Co' });
  books.addActor({ handle: 'alex', kind: 'human', displayName: 'Alex' });
  books.addActor({ handle: 'bot', kind: 'agent', displayName: 'Bot' });
  books.addAccount({ number: '1000', name: 'Cash', class: 'A' }, 'alex');
  books.addAccount({ number: '1100', name: 'Accounts Receivable', class: 'A' }, 'alex');
  books.addAccount({ number: '1400', name: 'Prepaid Insurance', class: 'A' }, 'alex');
  books.addAccount({ number: '2000', name: 'Accounts Payable', class: 'L' }, 'alex');
  books.addAccount({ number: '2500', name: 'Equipment Loan Payable', class: 'L' }, 'alex');
  books.addAccount({ number: '3000', name: 'Retained Earnings', class: 'E' }, 'alex');
  books.addAccount({ number: '3100', name: 'Owner Draws', class: 'E' }, 'alex');
  books.addAccount({ number: '4000', name: 'Sales', class: 'R' }, 'alex');
  const file = join(dir, 'src.csv');
  writeFileSync(file, 'synthetic\n');
  const src = books.addSource({ path: file }, 'alex').displayNo;
  const post = (date: string, memo: string, debit: string, credit: string, cents: bigint) => {
    postVia(books, { date, memo, cites: [{ source: src }], lines: [{ account: debit, amountCents: cents }, { account: credit, amountCents: -cents }] });
  };
  post('2025-01-01', 'Opening', '1000', '3000', 100_000n);
  post('2025-12-01', 'Owner draw', '3100', '1000', 10_000n);
  post('2026-02-01', 'AR credit balance', '4000', '1100', 20_000n);
  post('2026-02-02', 'AP debit balance', '2000', '1000', 15_000n);
  post('2026-02-03', 'Prepaid credit', '4000', '1400', 8_000n);
  post('2026-02-04', 'Loan debit', '2500', '1000', 12_000n);
  return books;
}

describe('forensic coverage branches', () => {
  it('flags negative AR/AP and abnormal asset/liability signs, and covers PBC kinds', () => {
    const books = booksWithSigns();
    try {
      const tb = books.trialBalance({ asOf: '2026-12-31' });
      const accounts = books.accounts().map((a) => ({ number: a.number, name: a.name, class: a.class, normal: a.normal }));
      const signs = detectAbnormalSigns(tb, accounts);
      const kinds = new Set(signs.map((f) => f.kind));
      assert.ok(kinds.has('negative_ar'));
      assert.ok(kinds.has('negative_ap'));
      assert.ok(kinds.has('abnormal_sign'));
      const report = runForensicScan(books, { taxYear: 2026 });
      assert.ok(report.pbcQuestions.length >= 1);
      const questions = buildPbcQuestions([
        { id: '1', kind: 'negative_cash', account: '1000', accountName: 'Cash', varianceCents: -1n, summary: 'x', deterministicAje: false },
        { id: '2', kind: 'negative_ar', account: '1100', accountName: 'AR', varianceCents: -1n, summary: 'x', deterministicAje: false },
        { id: '3', kind: 'negative_ap', account: '2000', accountName: 'AP', varianceCents: 1n, summary: 'x', deterministicAje: false },
        { id: '4', kind: 'abnormal_sign', account: '1400', accountName: 'Prepaid', varianceCents: -1n, summary: 'x', deterministicAje: false },
        { id: '5', kind: 'misposted_loan', account: '6800', accountName: 'Loan', varianceCents: 1n, summary: 'x', deterministicAje: false },
        { id: '6', kind: 'misposted_disposal', account: '4000', accountName: 'Sales', varianceCents: 1n, summary: 'x', deterministicAje: false },
        { id: '7', kind: 're_break', account: '3000', accountName: 'RE', varianceCents: 1n, summary: 'x', deterministicAje: true },
        { id: '8', kind: 'expensed_capex', account: '6300', accountName: 'Office', varianceCents: 1n, summary: 'x', deterministicAje: true },
        { id: '9', kind: 'suspense_balance', account: '6999', accountName: 'Suspense', varianceCents: 1n, summary: 'x', deterministicAje: true },
        { id: '10', kind: 'yoy_variance', account: '6100', accountName: 'Rent', varianceCents: 1n, summary: 'x', deterministicAje: false },
        { id: '11', kind: 'txn_outlier', account: '6300', accountName: 'Office', varianceCents: 1n, summary: 'x', deterministicAje: false },
      ]);
      assert.equal(questions.length, 11);
    } finally {
      books.close();
    }
  });

  it('covers CLI text output, usage errors, empty findings, and AJE source creation', async () => {
    const dir = tempDir();
    const booksPath = join(dir, 'books.sqlite');
    const books = Books.create(booksPath, { name: 'Clean Co' });
    books.addActor({ handle: 'alex', kind: 'human', displayName: 'Alex' });
    books.addAccount({ number: '1000', name: 'Cash', class: 'A' }, 'alex');
    books.addAccount({ number: '3000', name: 'Equity', class: 'E' }, 'alex');
    books.close();
    const text = await runCli(['forensic', 'scan', '--books', booksPath]);
    assert.equal(text.code, 0);
    assert.match(text.out, /No findings/);
    const badYear = await runCli(['forensic', 'scan', '--books', booksPath, '--year', '26']);
    assert.equal(badYear.code, 2);
    const noAs = await runCli(['forensic', 'draft', '--books', booksPath]);
    assert.equal(noAs.code, 2);
    const opened = Books.open(booksPath);
    try {
      const ids = stageForensicAjeProposals(opened, [{
        findingId: 're_break:3000',
        date: '2026-12-31',
        memo: '[PROPOSED AJE][is_aje:true] test',
        isAje: true,
        status: 'PROPOSED',
        lines: [
          { account: '3000', amountCents: 100n, memo: 'dr' },
          { account: '1000', amountCents: -100n, memo: 'cr' },
        ],
      }], 'alex');
      assert.equal(ids.length, 1);
      assert.throws(() => stageForensicAjeProposals(opened, [{
        findingId: 'bad',
        date: '2026-12-31',
        memo: 'bad',
        isAje: true,
        status: 'PROPOSED',
        lines: [
          { account: '3000', amountCents: 100n, memo: 'dr' },
          { account: '1000', amountCents: -50n, memo: 'cr' },
        ],
      }], 'alex'));
    } finally {
      opened.close();
    }
    const drafted = await runCli(['forensic', 'draft', '--books', booksPath, '--as', 'alex']);
    assert.equal(drafted.code, 0);
    assert.match(drafted.out, /Nothing was posted/);
  });

  it('returns 400 for forensic APIs when no books are loaded and ignores unknown routes', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'sa-forensic-nobooks-'));
    const srv = await startSaUiServer({ dir, port: 0 });
    try {
      const scan = await fetch(`${srv.url}/api/forensic/scan`, { headers: { host: `127.0.0.1:${String(srv.port)}` } });
      assert.equal(scan.status, 400);
      const draft = await fetch(`${srv.url}/api/forensic/draft-ajes`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-sovereign-csrf': srv.csrfToken, host: `127.0.0.1:${String(srv.port)}` },
        body: '{}',
      });
      assert.equal(draft.status, 400);
      const other = await fetch(`${srv.url}/api/forensic/unknown`, { headers: { host: `127.0.0.1:${String(srv.port)}` } });
      assert.equal(other.status, 404);
    } finally {
      await srv.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
