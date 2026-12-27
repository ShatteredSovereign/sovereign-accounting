import { strict as assert } from 'node:assert';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { main, type Io } from '../src/cli/main.ts';
import { Books } from '../src/core/index.ts';
import { postVia, rentDraft, smallBooks, tempDir } from './helpers.ts';

function io(): { x: Io; out: string[]; err: string[] } {
  const out: string[] = [];
  const err: string[] = [];
  return {
    out,
    err,
    x: {
      out: (t) => out.push(t),
      err: (t) => err.push(t),
      interactive: false,
      prompt: () => Promise.resolve(''),
    },
  };
}

async function sa(args: string[]): Promise<{ code: number; out: string; err: string }> {
  const o = io();
  const code = await main(args, o.x);
  return { code, out: o.out.join('\n'), err: o.err.join('\n') };
}

describe('sa lock Prior-Year Hard Lock', () => {
  it('locks a fiscal year, reports status, and refuses a backdated book entry', async () => {
    const { books, dir, path, src } = smallBooks();
    postVia(books, rentDraft(src, 100_000n, '2025-01-03'));
    books.close();

    const B = ['--books', path];
    const open = await sa(['lock', ...B]);
    assert.equal(open.code, 0, open.err);
    assert.match(open.out, /Period lock: open/);

    const locked = await sa(['lock', '--year', '2025', '--as', 'alex', '--reason', 'FY 2025 closed', ...B]);
    assert.equal(locked.code, 0, locked.err);
    assert.match(locked.out, /Locked books through 2025-12-31/);

    const status = await sa(['lock', 'status', '--json', ...B]);
    assert.equal(status.code, 0, status.err);
    const parsed = JSON.parse(status.out) as { closedThrough: string | null };
    assert.equal(parsed.closedThrough, '2025-12-31');

    const entry = join(dir, 'backdated.json');
    writeFileSync(entry, JSON.stringify({
      date: '2025-06-15',
      memo: 'Backdated rent',
      lines: [{ account: '6100', debit: '10.00' }, { account: '1000', credit: '10.00' }],
      cites: [{ source: src, line: 2, quote: 'Rent January' }],
    }));
    const refused = await sa(['propose', entry, '--as', 'bot', ...B]);
    assert.equal(refused.code, 1);
    assert.match(refused.err, /period through 2025-12-31 is closed/);
    assert.equal(refused.err.includes('    at '), false);

    const later = join(dir, 'open-year.json');
    writeFileSync(later, JSON.stringify({
      date: '2026-01-15',
      memo: 'January 2026 rent',
      lines: [{ account: '6100', debit: '10.00' }, { account: '1000', credit: '10.00' }],
      cites: [{ source: src, line: 2, quote: 'Rent January' }],
    }));
    const allowed = await sa(['propose', later, '--as', 'bot', ...B]);
    assert.equal(allowed.code, 0, allowed.err);
  });

  it('refuses an agent lock, a backwards close, and posting a proposal signed before the lock', async () => {
    const { books, path, src } = smallBooks();
    const pending = books.propose(rentDraft(src, 50_000n, '2025-02-01'), 'bot');
    books.sign({
      subject: `proposal:${String(pending.id)}`,
      role: 'approver',
      statement: 'ok',
      contentHash: pending.contentHash,
    }, 'alex');
    books.close();

    const B = ['--books', path];
    const agent = await sa(['lock', '--through', '2025-12-31', '--as', 'bot', '--reason', 'nope', ...B]);
    assert.equal(agent.code, 1);
    assert.match(agent.err, /only humans lock a period/);

    assert.equal((await sa(['lock', '--through', '2025-12-31', '--as', 'alex', '--reason', 'close 2025', ...B])).code, 0);
    const backwards = await sa(['lock', '--through', '2025-06-30', '--as', 'alex', '--reason', 'move back', ...B]);
    assert.equal(backwards.code, 1);
    assert.match(backwards.err, /cannot move period close backwards/);

    const posted = await sa(['post', String(pending.id), '--as', 'alex', ...B]);
    assert.equal(posted.code, 1);
    assert.match(posted.err, /period through 2025-12-31 is closed/);

    const reopened = Books.open(path);
    try {
      assert.equal(reopened.verify().ok, true, JSON.stringify(reopened.verify().problems));
      reopened.reopenPeriod({ newClosedThrough: null, reason: 'reopen for adjusting work' }, 'alex');
      assert.equal(reopened.periodLock().closedThrough, null);
      assert.equal(reopened.verify().ok, true);
    } finally {
      reopened.close();
    }
  });

  it('help lists sa lock and unknown lock flags stay usage errors', async () => {
    const help = await sa(['--help']);
    assert.equal(help.code, 0);
    assert.match(help.out, /lock \[--year YYYY \| --through YYYY-MM-DD\]/);
    const dir = tempDir();
    const books = join(dir, 'books.sqlite');
    assert.equal((await sa(['init', '--name', 'Lock Help Co', '--books', books])).code, 0);
    const both = await sa(['lock', '--year', '2025', '--through', '2025-12-31', '--as', 'alex', '--reason', 'x', '--books', books]);
    assert.equal(both.code, 2);
    assert.match(both.err, /not both/);
  });
});
