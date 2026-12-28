import { strict as assert } from 'node:assert';
import { DatabaseSync } from 'node:sqlite';
import { describe, it } from 'node:test';
import { Books } from '../src/core/index.ts';
import { DOMAIN_TABLES } from '../src/core/schema.ts';
import { postVia, rentDraft, smallBooks } from './helpers.ts';

/** These go straight to the file, skipping the Books API, to prove the database refuses on its own. */
describe('database-level rules (triggers and constraints)', () => {
  function raw() {
    const { books, path, src } = smallBooks();
    postVia(books, rentDraft(src));
    books.addAccount({ number: '3100', name: 'Retained Earnings', class: 'E' }, 'alex');
    books.renameAccount('6100', 'Office Rent', 'alex');
    postVia(books, { ...rentDraft(src, 25_000n, '2025-01-10'), memo: 'Accrue January rent', autoReverse: true, reverseDate: '2025-02-01' });
    const close = books.proposeYearEndClose({ throughDate: '2025-12-31', retainedEarningsAccount: '3100', source: src }, 'alex');
    if (close.proposal !== null) {
      const ref = `proposal:${String(close.proposal.id)}`;
      books.sign({ subject: ref, role: 'approver', statement: 'close', contentHash: books.subject(ref).contentHash }, 'alex');
      books.post(close.proposal.id, 'alex');
    }
    const open = books.propose(rentDraft(src), 'bot');
    books.recordExtraction({ source: src, extractor: 'test@1', profile: 'generic', rowCount: 1, proposals: { first: open.id, last: open.id }, checks: {} }, 'bot');
    books.finalizeYearEndClose({ throughDate: '2025-12-31', reason: 'schema fixture year-end', retainedEarningsAccount: '3100' }, 'alex');
    books.close();
    const db = new DatabaseSync(path);
    db.exec('PRAGMA foreign_keys = ON');
    return { db, path };
  }

  it('refuses UPDATE and DELETE on every table, including the journal and migrations', () => {
    const { db } = raw();
    for (const t of ['journal', 'migrations', ...DOMAIN_TABLES]) {
      assert.throws(() => db.exec(`UPDATE ${t} SET journal_seq = journal_seq`.replace('journal_seq = journal_seq', t === 'journal' ? 'ts = ts' : t === 'migrations' ? 'name = name' : 'journal_seq = journal_seq')), /append-only/, t);
      assert.throws(() => db.exec(`DELETE FROM ${t}`), /append-only/, t);
    }
    db.close();
  });

  it('refuses a journal row that does not extend the chain', () => {
    const { db } = raw();
    const head = db.prepare('SELECT max(seq) AS s FROM journal').get();
    const seq = Number(head?.s);
    const ins = db.prepare("INSERT INTO journal VALUES (?, ?, ?, '2026-01-01T00:00:00Z', 1, 'x', 'x', '{}', 1, 'sha256')");
    assert.throws(() => ins.run(seq + 2, Buffer.alloc(32), Buffer.alloc(32, 7)), /extend the chain/);
    assert.throws(() => ins.run(seq + 1, Buffer.alloc(32), Buffer.alloc(32, 7)), /extend the chain/);
    db.close();
  });

  it('refuses a domain row that is not written with its journal event', () => {
    const { db } = raw();
    assert.throws(() => db.exec("INSERT INTO accounts VALUES (99, '9999', 'Sneaky', 'A', 'D', 1)"), /with its journal event/);
    db.close();
  });

  it('refuses sign-offs and postings by non-humans even inside a correct event', () => {
    const { db } = raw();
    db.exec('BEGIN');
    const last = db.prepare('SELECT seq, hash FROM journal ORDER BY seq DESC LIMIT 1').get();
    db.prepare("INSERT INTO journal VALUES (?, ?, ?, '2026-01-01T00:00:00Z', 3, 'signoff.added', 'sig:9', '{}', 1, 'sha256')").run(Number(last?.seq) + 1, last?.hash ?? null, Buffer.alloc(32, 9));
    assert.throws(() => db.prepare("INSERT INTO signoffs VALUES (9, 'proposal:2', ?, 'approver', 3, 'agent says ok', ?, NULL, 'now', 1, 'sha256', 'none', ?)").run(Buffer.alloc(32), Buffer.alloc(32), Number(last?.seq) + 1), /only humans sign/);
    assert.throws(() => db.prepare("INSERT INTO entries VALUES (9, 9, '2025-01-01', 'book', 'x', 1, 1, NULL, 2, 1, 3, ?)").run(Number(last?.seq) + 1), /only humans post/);
    db.exec('ROLLBACK');
    db.close();
  });

  it('refuses unbalanced entry headers, zero lines, and unsafe stored paths', () => {
    const { db } = raw();
    db.exec('PRAGMA foreign_keys = OFF');
    for (const t of DOMAIN_TABLES) db.exec(`DROP TRIGGER ${t}_with_event`);
    db.exec('DROP TRIGGER entries_human_only');
    assert.throws(() => db.exec("INSERT INTO entries VALUES (50, 50, '2025-01-01', 'book', 'x', 100, 99, NULL, 2, 1, 2, 1)"), /CHECK/);
    assert.throws(() => db.exec('INSERT INTO lines VALUES (1, 9, 1, 0, NULL, 1)'), /CHECK/);
    for (const p of ['/etc/passwd', 'sources/../../x', 'sources\\x', 'other/x']) {
      assert.throws(() => db.prepare("INSERT INTO source_docs VALUES (50, 'S-0050', ?, 1, 't', 'n', ?, 'client', 'now', 2, 1)").run(Buffer.alloc(32, 5), p), /CHECK/, p);
    }
    db.close();
  });

  it('refuses to open a books file whose migration record differs from the code', () => {
    const { db, path } = raw();
    db.exec('DROP TRIGGER migrations_no_update');
    db.exec("UPDATE migrations SET sha256 = '" + '0'.repeat(64) + "'");
    db.close();
    assert.throws(() => Books.open(path), { code: 'SCHEMA' });
  });

  it('refuses to open a books file from a newer version', () => {
    const { db, path } = raw();
    db.exec("INSERT INTO migrations VALUES (99, 'future', '" + 'a'.repeat(64) + "', 'now')");
    db.close();
    assert.throws(() => Books.open(path), /upgrade sovereign-accounting/);
  });
});

describe('batch atomicity when the caller catches a failed write', () => {
  it('a write that fails after its journal row was appended leaves nothing behind, even if the error is swallowed', () => {
    const { books, path, src } = smallBooks();
    // A trigger the library did not create makes the domain insert fail after the journal row is in.
    const db = new DatabaseSync(path);
    db.exec("CREATE TRIGGER boom BEFORE INSERT ON proposals BEGIN SELECT RAISE(ABORT, 'boom'); END");
    db.close();
    const before = books.verify().journalRows;
    let caught = false;
    books.batch(() => {
      try {
        books.propose(rentDraft(src), 'bot');
      } catch {
        caught = true;
      }
    });
    assert.ok(caught, 'the failing write threw');
    const after = books.verify();
    assert.equal(after.journalRows, before, 'no journal row from the failed write');
    assert.deepEqual(after.problems.map((p) => p.code), ['SCHEMA_CHANGED'], 'only the added trigger is reported');
  });
});
