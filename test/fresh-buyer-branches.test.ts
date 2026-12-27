import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { main, type Io } from '../src/cli/main.ts';
import { Books } from '../src/core/index.ts';
import { exportBooksTaxHandoff } from '../src/export/books-handoff.ts';
import { suggestAccountClass } from '../src/migrations/sanitize.ts';
import { initEntityProfileFromBooks } from '../src/profile/init.ts';
import { recodeItem } from '../src/recode/index.ts';
import { postUiJournalEntry } from '../src/ui/journal.ts';
import { looksLikeTrialBalanceCsv } from '../src/ui/api-buyer.ts';
import { startSaUiServer } from '../src/ui/index.ts';

function captureIo(): { io: Io; out: string[]; err: string[] } {
  const out: string[] = [];
  const err: string[] = [];
  return {
    out,
    err,
    io: { out: (s) => out.push(s), err: (s) => err.push(s), interactive: false, prompt: () => Promise.resolve('') },
  };
}

function tmpBooks(prefix: string): { dir: string; booksPath: string } {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  return { dir, booksPath: join(dir, 'books.sqlite') };
}

describe('fresh-buyer branch coverage for recode, journal, profile, and classification', () => {
  it('classifies remaining COA prefixes and falls back to keywords only without a code', () => {
    assert.equal(suggestAccountClass('', 'AP', '2000'), 'L');
    assert.equal(suggestAccountClass('', 'Sales', '4000'), 'R');
    assert.equal(suggestAccountClass('', 'COGS', '5000'), 'X');
    assert.equal(suggestAccountClass('', 'Other', '7000'), 'X');
    assert.equal(suggestAccountClass('', 'Other', '8000'), 'X');
    assert.equal(suggestAccountClass('', 'Other', '9000'), 'X');
    assert.equal(suggestAccountClass('', 'Cash', 'cash'), 'A');
    assert.equal(suggestAccountClass('', 'Mystery', '0000'), 'X');
    assert.equal(looksLikeTrialBalanceCsv('code,name,debit,credit\n'), true);
    assert.equal(looksLikeTrialBalanceCsv('date,description,amount\n'), false);
  });

  it('covers recode CLI text modes, posted-entry recode, agent propose-only, and refusals', async () => {
    const { dir, booksPath } = tmpBooks('sa-recode-br-');
    const csvPath = join(dir, 'bank.csv');
    writeFileSync(csvPath, 'date,description,amount\n2026-01-03,Office Depot,-42.10\n2026-01-04,Client payment,100.00\n');
    try {
      assert.equal(await main(['init', '--name', 'Branch Recode Co', '--books', booksPath], captureIo().io), 0);
      assert.equal(await main(['actor', 'add', 'tyler', '--kind', 'human', '--name', 'Tyler', '--books', booksPath], captureIo().io), 0);
      assert.equal(await main(['actor', 'add', 'helper', '--kind', 'agent', '--name', 'Helper', '--books', booksPath], captureIo().io), 0);
      assert.equal(await main(['account', 'add', '1000', 'Checking', '--class', 'A', '--as', 'tyler', '--books', booksPath], captureIo().io), 0);
      assert.equal(await main(['account', 'add', '6100', 'Office', '--class', 'X', '--as', 'tyler', '--books', booksPath], captureIo().io), 0);
      assert.equal(await main(['account', 'add', '4000', 'Revenue', '--class', 'R', '--as', 'tyler', '--books', booksPath], captureIo().io), 0);
      assert.equal(await main(['account', 'add', '6900', 'Uncategorized Suspense', '--class', 'X', '--as', 'tyler', '--books', booksPath], captureIo().io), 0);
      assert.equal(await main(['intake', csvPath, '--as', 'tyler', '--bank-account', '1000', '--offset-account', '6900', '--books', booksPath], captureIo().io), 0);

      const listed = captureIo();
      assert.equal(await main(['recode', '--books', booksPath], listed.io), 0);
      assert.match(listed.out.join('\n'), /proposal/);
      const emptyPattern = captureIo();
      assert.equal(await main(['recode', '--pattern', 'NoSuchMemo', '--account', '6100', '--as', 'tyler', '--books', booksPath], emptyPattern.io), 0);
      assert.match(emptyPattern.out.join('\n'), /No suspense items matched/);
      assert.equal(await main(['recode', 'pattern', 'Office', '--account', '6100', '--as', 'tyler', '--books', booksPath], captureIo().io), 0);

      const books = Books.open(booksPath);
      try {
        const remaining = books.proposals('open');
        assert.equal(remaining.length > 0, true);
        const original = remaining[0]!;
        const agentResult = recodeItem(books, { kind: 'proposal', id: original.id, targetAccount: '4000', by: 'helper' });
        assert.equal(agentResult.postedEntry, null);
        const openReplacement = books.proposals('open').find((p) => p.id === agentResult.replacementProposalId);
        assert.equal(openReplacement !== undefined, true);
        const subj = books.subject(`proposal:${String(original.id)}`);
        books.sign({ subject: subj.ref, role: 'approver', statement: 'Approved original suspense', contentHash: subj.contentHash }, 'tyler');
        assert.throws(() => books.post(original.id, 'tyler'));
        const replacementSubj = books.subject(`proposal:${String(agentResult.replacementProposalId)}`);
        books.sign({ subject: replacementSubj.ref, role: 'approver', statement: 'Approved replacement', contentHash: replacementSubj.contentHash }, 'tyler');
        books.post(agentResult.replacementProposalId, 'tyler');

        const leftoverCsv = join(dir, 'bank2.csv');
        writeFileSync(leftoverCsv, 'date,description,amount\n2026-01-05,Staples,-9.00\n');
        books.close();
        assert.equal(await main(['intake', leftoverCsv, '--as', 'tyler', '--bank-account', '1000', '--offset-account', '6900', '--books', booksPath], captureIo().io), 0);
        const books2 = Books.open(booksPath);
        try {
          const open = books2.proposals('open').find((p) => p.entry.lines.some((l) => l.account === '6900'))!;
          const postedSubj = books2.subject(`proposal:${String(open.id)}`);
          books2.sign({ subject: postedSubj.ref, role: 'approver', statement: 'Approved suspense for posted recode', contentHash: postedSubj.contentHash }, 'tyler');
          const posted = books2.post(open.id, 'tyler');
          const recodedPosted = recodeItem(books2, { kind: 'entry', id: posted.number, targetAccount: '6100', by: 'tyler' });
          assert.equal(recodedPosted.kind, 'entry');
          assert.equal(recodedPosted.postedEntry, null);
          assert.equal(recodedPosted.reversalEntry, null);
          assert.throws(() => recodeItem(books2, { kind: 'entry', id: posted.number, targetAccount: '4000', by: 'tyler' }));
          assert.throws(() => recodeItem(books2, { kind: 'entry', id: 9999, targetAccount: '4000', by: 'tyler' }));
          assert.throws(() => recodeItem(books2, { kind: 'proposal', id: open.id, targetAccount: '4000', by: 'tyler' }));
          assert.equal(await main(['recode', `je:${String(posted.number)}`, '--account', '4000', '--as', 'tyler', '--books', booksPath], captureIo().io), 1);
        } finally {
          books2.close();
        }
      } finally {
        try { books.close(); } catch { /* already closed before second intake */ }
      }

      const jeList = captureIo();
      assert.equal(await main(['recode', 'list', '--books', booksPath], jeList.io), 0);
      assert.equal(await main(['recode', 'not-an-id', '--account', '6100', '--as', 'tyler', '--books', booksPath], captureIo().io), 2);
      assert.equal(await main(['recode', 'je:bad', '--account', '6100', '--as', 'tyler', '--books', booksPath], captureIo().io), 2);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('covers journal form validation, default actor, profile defaults, and tax-handoff text output', async () => {
    const { dir, booksPath } = tmpBooks('sa-je-br-');
    try {
      const books = Books.create(booksPath, { name: 'Journal Branch Co (SYNTHETIC)' });
      books.addAccount({ number: '1000', name: 'Cash', class: 'A' }, 'system');
      books.addAccount({ number: '6100', name: 'Rent', class: 'X' }, 'system');
      try {
        assert.throws(() => postUiJournalEntry(books, { date: '2026-01-05', memo: 'x', citation: '', lines: [{ account: '6100', debit: '1.00', credit: '' }] }));
        assert.throws(() => postUiJournalEntry(books, { date: '2026-01-05', memo: 'x', citation: 'n', lines: [{ account: '6100', debit: '-1.00', credit: '' }, { account: '1000', debit: '', credit: '1.00' }] }));
        assert.throws(() => postUiJournalEntry(books, { date: '2026-01-05', memo: 'x', citation: 'n', lines: [{ account: '6100', debit: '1.00', credit: '1.00' }, { account: '1000', debit: '', credit: '1.00' }] }));
        assert.throws(() => postUiJournalEntry(books, { date: '2026-01-05', memo: 'x', citation: 'n', lines: [{ account: '6100', debit: '', credit: '' }, { account: '1000', debit: '', credit: '1.00' }] }));
        const posted = postUiJournalEntry(books, {
          date: '2026-01-05',
          memo: 'Cash rent',
          citation: '',
          lines: [{ account: '6100', debit: '10.00', credit: '' }, { account: '1000', debit: '', credit: '10.00' }],
        });
        assert.equal(posted.entryNumber > 0, true);
        const defaults = initEntityProfileFromBooks({ booksPath });
        assert.equal(defaults.legalName, 'Journal Branch Co (SYNTHETIC)');
        assert.equal(defaults.entityType, 'sole_prop');
        const blankAddr = initEntityProfileFromBooks({ booksPath, address: '   ', accountingMethod: 'cash', entityId: 'journal-branch' });
        assert.equal(blankAddr.entityId, 'journal-branch');
        const handoff = exportBooksTaxHandoff(books, { generatedAt: '2026-12-27T00:00:00.000Z', tier: 'personal' });
        assert.match(handoff.content, /sovereign.tax-handoff.v1/);
      } finally {
        books.close();
      }

      const textOut = captureIo();
      assert.equal(await main(['tax-handoff', '--books', booksPath], textOut.io), 0);
      assert.match(textOut.out.join('\n'), /sovereign.tax-handoff.v1/);
      const fileOut = captureIo();
      const outPath = join(dir, 'handoff.json');
      assert.equal(await main(['tax-handoff', '--books', booksPath, '--out', outPath], fileOut.io), 0);
      assert.match(fileOut.out.join('\n'), /Wrote sovereign.tax-handoff.v1/);
      assert.equal(await main(['tax-handoff', '--books', booksPath, '--tax-year', '26'], captureIo().io), 2);
      assert.equal(await main(['entity-profile', 'init', '--file', join(dir, 'profile.json'), '--books', booksPath], captureIo().io), 0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('rejects malformed buyer API bodies and uninitialized books', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'sa-buyer-br-'));
    const srv = await startSaUiServer({ host: '127.0.0.1', port: 0, dir, dataDir: dir });
    const base = srv.url.endsWith('/') ? srv.url : `${srv.url}/`;
    const headers = { host: `127.0.0.1:${String(srv.port)}`, origin: srv.url, 'x-sovereign-csrf': srv.csrfToken, 'content-type': 'application/json' };
    try {
      const noBooks = await fetch(`${base}api/journal`, { method: 'POST', headers, body: JSON.stringify({ date: '2026-01-05', memo: 'x', lines: [] }) });
      assert.equal(noBooks.status, 400);
      const badJson = await fetch(`${base}api/journal`, { method: 'POST', headers, body: '{not-json' });
      assert.equal(badJson.status, 400);
      const recodeNoBooks = await fetch(`${base}api/recode`, { method: 'POST', headers, body: JSON.stringify({ kind: 'proposal', id: 1, account: '6100' }) });
      assert.equal(recodeNoBooks.status, 400);
      const queueNoBooks = await fetch(`${base}api/recode/queue`, { headers: { host: headers.host } });
      assert.equal(queueNoBooks.status, 400);
    } finally {
      await srv.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
