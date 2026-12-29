import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, it } from 'node:test';
import { Books } from '../src/core/index.ts';

describe('journal_by_type_ref index regression', () => {
  it('uses journal_by_type_ref for proposalIsSuperseded lookups and preserves supersede semantics', () => {
    const dir = mkdtempSync(join(tmpdir(), 'sa-idx-'));
    try {
      const dbPath = join(dir, 'books.sqlite');
      const books = Books.create(dbPath, { name: 'Index Test' });
      books.addActor({ handle: 'pat', kind: 'human', displayName: 'Pat' });
      books.addAccount({ number: '1000', name: 'Cash', class: 'A' }, 'pat');
      books.addAccount({ number: '4000', name: 'Revenue', class: 'R' }, 'pat');
      writeFileSync(join(dir, 'src.csv'), 'x\n');
      const src = books.addSource({ path: join(dir, 'src.csv') }, 'pat').displayNo;

      const p1 = books.propose({
        date: '2026-01-10',
        memo: 'orig',
        lines: [{ account: '1000', amountCents: 100n }, { account: '4000', amountCents: -100n }],
        cites: [{ source: src }],
      }, 'pat');
      const p2 = books.propose({
        date: '2026-01-10',
        memo: 'replacement',
        lines: [{ account: '1000', amountCents: 100n }, { account: '4000', amountCents: -100n }],
        cites: [{ source: src }],
      }, 'pat');
      books.supersedeProposal(p1.id, p2.id, 'pat');

      books.sign({ subject: `proposal:${p1.id}`, role: 'approver', statement: 'ok', contentHash: p1.contentHash }, 'pat');
      assert.throws(() => books.post(p1.id, 'pat'), /recoded/);

      books.sign({ subject: `proposal:${p2.id}`, role: 'approver', statement: 'ok', contentHash: p2.contentHash }, 'pat');
      const posted = books.post(p2.id, 'pat');
      assert.equal(posted.proposalId, p2.id);
      assert.equal(books.verify().ok, true);
      books.close();

      const raw = new DatabaseSync(dbPath);
      const plan = raw.prepare(
        "EXPLAIN QUERY PLAN SELECT seq FROM journal WHERE type = 'proposal.superseded' AND ref = ? LIMIT 1",
      ).all('proposal:1') as { detail: string }[];
      raw.close();
      const planText = plan.map((r) => r.detail).join(' | ');
      assert.match(planText, /journal_by_type_ref/, `expected index lookup, got: ${planText}`);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
