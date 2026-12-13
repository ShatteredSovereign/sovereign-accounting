import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after } from 'node:test';
import { Books } from '../src/core/index.ts';

const dirs: string[] = [];
after(() => {
  for (const d of dirs) {
    try {
      rmSync(d, { recursive: true, force: true, maxRetries: 5 });
    } catch {
      // Windows keeps a file locked while any handle is open; a leftover temp folder is harmless.
    }
  }
});

export function tempDir(): string {
  const d = mkdtempSync(join(tmpdir(), 'sa-test-'));
  dirs.push(d);
  return d;
}

export function counterClock(start = Date.UTC(2026, 0, 1)): () => string {
  let n = 0;
  return () => new Date(start + 1000 * n++).toISOString();
}

/** A small set of books: one human, one agent, a few accounts and a source file. */
export function smallBooks(): { books: Books; dir: string; path: string; src: string } {
  const dir = tempDir();
  const path = join(dir, 'books.sqlite');
  const books = Books.create(path, { name: 'Test Co. (SYNTHETIC)' }, { clock: counterClock() });
  books.addActor({ handle: 'alex', kind: 'human', displayName: 'Alex Test' });
  books.addActor({ handle: 'bot', kind: 'agent', displayName: 'Test agent' });
  books.addAccount({ number: '1000', name: 'Cash', class: 'A' }, 'alex');
  books.addAccount({ number: '4000', name: 'Sales', class: 'R' }, 'alex');
  books.addAccount({ number: '6100', name: 'Rent', class: 'X' }, 'alex');
  const file = join(dir, 'statement.csv');
  writeFileSync(file, 'date,description,amount\n2025-01-03,Rent January,-1000.00\n2025-01-10,Customer deposit,2500.00\n');
  const src = books.addSource({ path: file }, 'alex').displayNo;
  return { books, dir, path, src };
}

export function rentDraft(src: string, cents = 100_000n, date = '2025-01-03') {
  return {
    date,
    memo: 'Rent January',
    lines: [{ account: '6100', amountCents: cents }, { account: '1000', amountCents: -cents }],
    cites: [{ source: src, line: 2, quote: 'Rent January' }],
  };
}

/** Propose as the agent, approve and post as the human. Returns the entry number. */
export function postVia(books: Books, draft: Parameters<Books['propose']>[0]): number {
  const p = books.propose(draft, 'bot');
  const ref = `proposal:${p.id}`;
  books.sign({ subject: ref, role: 'approver', statement: 'ok', contentHash: books.subject(ref).contentHash }, 'alex');
  return books.post(p.id, 'alex').number;
}

/**
 * Open the file directly with every trigger removed, the way an attacker with file access would.
 * By default the triggers are put back exactly as they were afterwards, which models a careful
 * attacker and keeps the schema check quiet; pass leaveTriggersDropped to test that check.
 */
export function tamper(path: string, fn: (db: DatabaseSync) => void, options: { leaveTriggersDropped?: boolean } = {}): void {
  const db = new DatabaseSync(path);
  const triggers = db.prepare("SELECT name, sql FROM sqlite_master WHERE type = 'trigger'").all();
  for (const t of triggers) db.exec(`DROP TRIGGER "${String(t.name)}"`);
  db.exec('PRAGMA foreign_keys = OFF');
  fn(db);
  if (options.leaveTriggersDropped !== true) for (const t of triggers) db.exec(String(t.sql));
  db.close();
}

export function codes(books: Books, opts: { expectedHead?: string } = {}): string[] {
  return books.verify(opts).problems.map((p) => p.code);
}
