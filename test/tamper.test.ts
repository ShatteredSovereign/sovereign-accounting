/**
 * Red team: someone with the books file and a SQLite shell drops every trigger and edits rows
 * directly. Each test says what they did and what verify reports. The last group covers what the
 * chain cannot catch on its own, and what does catch it.
 */
import { strict as assert } from 'node:assert';
import { generateKeyPairSync } from 'node:crypto';
import { chmodSync, mkdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { describe, it } from 'node:test';
import { Books, canonicalize } from '../src/core/index.ts';
import { sha256 } from '../src/core/hash.ts';
import { eventHash, GENESIS } from '../src/core/journal.ts';
import { codes, rentDraft, smallBooks, tamper } from './helpers.ts';

function fixture(withKey = false) {
  const s = smallBooks();
  let key: ReturnType<typeof generateKeyPairSync> | undefined;
  if (withKey) {
    key = generateKeyPairSync('ed25519');
    s.books.addActor({ handle: 'kim', kind: 'human', displayName: 'Kim', publicKey: key.publicKey });
  }
  const signer = withKey ? 'kim' : 'alex';
  const post = (draft: ReturnType<typeof rentDraft>) => {
    const p = s.books.propose(draft, 'bot');
    const subject = `proposal:${p.id}`;
    s.books.sign({ subject, role: 'approver', statement: 'ok', contentHash: p.contentHash, ...(key ? { privateKey: key.privateKey } : {}) }, signer);
    s.books.post(p.id, signer);
  };
  post(rentDraft(s.src, 100_000n, '2025-01-03'));
  post(rentDraft(s.src, 120_000n, '2025-02-03'));
  s.books.propose(rentDraft(s.src, 130_000n, '2025-03-03'), 'bot');
  const head = s.books.head().hash;
  assert.ok(s.books.verify().ok);
  s.books.close();
  const reopen = () => Books.open(s.path);
  return { ...s, head, reopen };
}

function verifyCodes(fx: ReturnType<typeof fixture>, opts: { expectedHead?: string } = {}): string[] {
  const b = fx.reopen();
  try {
    return codes(b, opts);
  } finally {
    b.close();
  }
}

const has = (list: string[], ...want: string[]): boolean => {
  for (const w of want) assert.ok(list.includes(w), `expected ${w} in ${list.join(', ')}`);
  return true;
};

describe('red team: direct edits are detected', () => {
  it('editing a journal payload breaks the chain', () => {
    const fx = fixture();
    tamper(fx.path, (db) => db.exec(`UPDATE journal SET payload = replace(payload, '"100000"', '"10000"') WHERE type = 'proposal.created'`));
    assert.ok(has(verifyCodes(fx), 'CHAIN_HASH'));
  });

  it('editing amounts in the lines table (kept balanced) is a replay mismatch', () => {
    const fx = fixture();
    tamper(fx.path, (db) => db.exec('UPDATE lines SET amount_cents = amount_cents / 10 WHERE entry_id = 1'));
    const c = verifyCodes(fx);
    assert.ok(has(c, 'ROW_CHANGED'));
    assert.ok(!c.includes('CHAIN_HASH'), 'the journal itself was untouched');
  });

  it('editing one side only also shows the entry and the trial balance out of balance', () => {
    const fx = fixture();
    tamper(fx.path, (db) => db.exec('UPDATE lines SET amount_cents = 1 WHERE entry_id = 1 AND line_no = 1'));
    assert.ok(has(verifyCodes(fx), 'ROW_CHANGED', 'ENTRY_UNBALANCED', 'TB_NOT_ZERO'));
  });

  it('deleting a line is detected', () => {
    const fx = fixture();
    tamper(fx.path, (db) => db.exec('DELETE FROM lines WHERE entry_id = 2 AND line_no = 2'));
    assert.ok(has(verifyCodes(fx), 'ROW_MISSING', 'ENTRY_LINES'));
  });

  it('deleting a journal row from the middle is detected', () => {
    const fx = fixture();
    tamper(fx.path, (db) => db.exec('DELETE FROM journal WHERE seq = 5'));
    assert.ok(has(verifyCodes(fx), 'CHAIN_GAP', 'CHAIN_LINK'));
  });

  it('swapping two journal rows is detected', () => {
    const fx = fixture();
    tamper(fx.path, (db) => {
      db.exec('UPDATE journal SET seq = 1000000 WHERE seq = 6');
      db.exec('UPDATE journal SET seq = 6 WHERE seq = 7');
      db.exec('UPDATE journal SET seq = 7 WHERE seq = 1000000');
    });
    assert.ok(has(verifyCodes(fx), 'CHAIN_LINK'));
  });

  it('inserting rows behind the journal (a forged sign-off and posting) is detected', () => {
    const fx = fixture();
    tamper(fx.path, (db) => {
      const p = db.prepare('SELECT payload_sha FROM proposals WHERE id = 3').get();
      db.prepare("INSERT INTO signoffs VALUES (90, 'proposal:3', ?, 'approver', 2, 'forged', ?, NULL, '2026-01-01T00:00:00Z', 1, 'sha256', 'none', 1)").run(p?.payload_sha ?? null, Buffer.alloc(32, 1));
      db.exec("INSERT INTO entries VALUES (90, 90, '2025-03-03', 'book', 'Rent January', 130000, 130000, NULL, 3, 90, 2, 1)");
      db.exec('INSERT INTO lines VALUES (90, 1, 3, 130000, NULL, 1), (90, 2, 1, -130000, NULL, 1)');
    });
    assert.ok(has(verifyCodes(fx), 'ROW_NOT_IN_JOURNAL', 'SIGNOFF_HEAD'));
  });

  it('a forged agent sign-off appended with a correctly hashed journal row is still refused', () => {
    const fx = fixture();
    tamper(fx.path, (db) => {
      const last = db.prepare('SELECT seq, hash FROM journal ORDER BY seq DESC LIMIT 1').get();
      const seq = Number(last?.seq) + 1;
      const prev = Buffer.from(last?.hash as Uint8Array);
      const sha = db.prepare('SELECT payload_sha FROM proposals WHERE id = 3').get()?.payload_sha as Uint8Array;
      const payload = { id: 3, subjectRef: 'proposal:3', contentHash: Buffer.from(sha).toString('hex'), role: 'approver', actorId: 3, statement: 'agent approves', headHash: prev.toString('hex'), signature: null, signoffVer: 1, hashAlg: 'sha256', sigAlg: 'none' };
      const ev = { seq, ts: '2026-02-01T00:00:00.000Z', actorId: 3, type: 'signoff.added', ref: 'sig:3', payload, chainVer: 1, hashAlg: 'sha256' };
      db.prepare('INSERT INTO journal VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?)').run(seq, prev, eventHash(prev, ev), ev.ts, 3, ev.type, ev.ref, canonicalize(payload), 'sha256');
      db.prepare("INSERT INTO signoffs VALUES (3, 'proposal:3', ?, 'approver', 3, 'agent approves', ?, NULL, ?, 1, 'sha256', 'none', ?)").run(sha, prev, ev.ts, seq);
    });
    assert.ok(has(verifyCodes(fx), 'SIGNOFF_NOT_HUMAN', 'REPLAY_FAILED'));
  });

  it('a float or non-canonical number written into a payload is detected', () => {
    const fx = fixture();
    tamper(fx.path, (db) => db.exec(`UPDATE journal SET payload = replace(payload, '"amountCents":"100000"', '"amountCents":1000.00') WHERE type = 'proposal.created'`));
    assert.ok(has(verifyCodes(fx), 'PAYLOAD_NOT_CANONICAL', 'CHAIN_HASH'));
  });

  it('a payload that is not JSON is detected', () => {
    const fx = fixture();
    tamper(fx.path, (db) => db.exec("UPDATE journal SET payload = '{oops' WHERE seq = 4"));
    assert.ok(has(verifyCodes(fx), 'PAYLOAD_NOT_JSON'));
  });

  it('a changed or missing source file is detected', () => {
    const fx = fixture();
    const b = fx.reopen();
    const stored = join(fx.dir, ...b.source(fx.src).storedPath.split('/'));
    b.close();
    chmodSync(stored, 0o644);
    writeFileSync(stored, 'date,description,amount\n2025-01-03,Rent January,-1.00\n');
    assert.ok(has(verifyCodes(fx), 'SOURCE_CHANGED'));
    unlinkSync(stored);
    assert.ok(has(verifyCodes(fx), 'SOURCE_MISSING'));
  });

  it('a stray file in the evidence folder is reported as a warning, not an error', () => {
    const fx = fixture();
    mkdirSync(join(fx.dir, 'sources', 'zz'), { recursive: true });
    writeFileSync(join(fx.dir, 'sources', 'zz', 'extra.csv'), 'hello');
    const b = fx.reopen();
    const report = b.verify();
    b.close();
    assert.ok(report.ok);
    assert.deepEqual(report.warnings.map((w) => [w.code, w.ref]), [['SOURCE_UNREFERENCED', 'sources/zz/extra.csv']]);
  });

  it('a changed schema is detected: dropped trigger, added trigger, added column, added table', () => {
    const dropped = fixture();
    tamper(dropped.path, () => undefined, { leaveTriggersDropped: true });
    assert.ok(has(verifyCodes(dropped), 'SCHEMA_CHANGED'));

    const trig = fixture();
    tamper(trig.path, (db) => db.exec("CREATE TRIGGER sneaky AFTER INSERT ON lines BEGIN UPDATE lines SET memo = 'x' WHERE id = NEW.id; END"));
    assert.ok(has(verifyCodes(trig), 'SCHEMA_CHANGED'));

    const col = fixture();
    tamper(col.path, (db) => db.exec('ALTER TABLE journal ADD COLUMN hacked TEXT'));
    assert.ok(has(verifyCodes(col), 'SCHEMA_CHANGED'));

    const tbl = fixture();
    tamper(tbl.path, (db) => db.exec('CREATE TABLE notes (x TEXT)'));
    assert.ok(has(verifyCodes(tbl), 'SCHEMA_CHANGED'));
  });

  it('a stored path pointed outside the books folder is refused, not followed', () => {
    const fx = fixture();
    tamper(fx.path, (db) => {
      db.exec('PRAGMA ignore_check_constraints = ON');
      db.exec("UPDATE source_docs SET stored_path = 'sources/../../../etc/passwd'");
    });
    assert.ok(has(verifyCodes(fx), 'SOURCE_PATH', 'ROW_CHANGED'));
  });

  it('a column named "__proto__" is compared as data and does not break verification (FM-014)', () => {
    const fx = fixture();
    tamper(fx.path, (db) => db.exec(`ALTER TABLE accounts ADD COLUMN "__proto__" TEXT DEFAULT 'x'`));
    const found = verifyCodes(fx);
    assert.ok(has(found, 'SCHEMA_CHANGED', 'ROW_CHANGED'));
  });

  it('a flipped bit in a key signature is detected', () => {
    const fx = fixture(true);
    tamper(fx.path, (db) => db.exec("UPDATE signoffs SET signature = zeroblob(64) WHERE id = 1"));
    assert.ok(has(verifyCodes(fx), 'SIGNATURE_INVALID', 'ROW_CHANGED'));
  });

  it('a changed proposal row breaks the sign-off bound to it', () => {
    const fx = fixture();
    tamper(fx.path, (db) => {
      const p = db.prepare('SELECT payload FROM proposals WHERE id = 1').get();
      const text = String(p?.payload).replace('"100000"', '"90000"').replace('"-100000"', '"-90000"');
      db.prepare('UPDATE proposals SET payload = ?, payload_sha = ? WHERE id = 1').run(text, sha256(text));
    });
    assert.ok(has(verifyCodes(fx), 'SIGNOFF_INVALID', 'ENTRY_NOT_APPROVED', 'ROW_CHANGED'));
  });
});

/**
 * The strongest attacker: rewrites a past entry everywhere it appears and recomputes every hash,
 * so the file is internally consistent again. The chain alone cannot catch this.
 */
function rewriteHistory(db: DatabaseSync): void {
  const amount = (s: string) => s.replace('"100000"', '"90000"').replace('"-100000"', '"-90000"');
  const rows = db.prepare('SELECT seq, ts, actor_id, type, ref, payload FROM journal ORDER BY seq').all();
  let prev = GENESIS;
  let newSha = '';
  for (const r of rows) {
    let payload = JSON.parse(String(r.payload)) as Record<string, unknown>;
    if (r.type === 'proposal.created' && payload.id === 1) {
      payload = JSON.parse(amount(String(r.payload))) as Record<string, unknown>;
      const text = canonicalize(payload.entry);
      newSha = sha256(text).toString('hex');
      db.prepare('UPDATE proposals SET payload = ?, payload_sha = ? WHERE id = 1').run(text, sha256(text));
    }
    if (r.type === 'signoff.added') {
      if (payload.subjectRef === 'proposal:1') payload.contentHash = newSha;
      payload.headHash = prev.toString('hex');
      db.prepare('UPDATE signoffs SET content_hash = ?, head_hash = ? WHERE id = ?').run(Buffer.from(String(payload.contentHash), 'hex'), prev, Number(payload.id));
    }
    const ev = { seq: Number(r.seq), ts: String(r.ts), actorId: Number(r.actor_id), type: String(r.type), ref: String(r.ref), payload: payload as never, chainVer: 1, hashAlg: 'sha256' };
    const h = eventHash(prev, ev);
    db.prepare('UPDATE journal SET prev_hash = ?, hash = ?, payload = ? WHERE seq = ?').run(prev, h, canonicalize(payload), ev.seq);
    prev = h;
  }
  db.exec('UPDATE lines SET amount_cents = amount_cents * 9 / 10 WHERE entry_id = 1');
  db.exec('UPDATE entries SET debit_cents = 90000, credit_cents = 90000 WHERE id = 1');
}

describe('red team: what the chain alone cannot catch, and what does', () => {
  it('a full rewrite with every hash recomputed passes verify on its own (documented limit)', () => {
    const fx = fixture();
    tamper(fx.path, rewriteHistory);
    assert.deepEqual(verifyCodes(fx), []);
  });

  it('...but fails when checked against a head hash kept somewhere else', () => {
    const fx = fixture();
    tamper(fx.path, rewriteHistory);
    assert.ok(has(verifyCodes(fx, { expectedHead: fx.head }), 'HEAD_NOT_FOUND'));
  });

  it('...and fails when the sign-off was made with a key the attacker does not hold', () => {
    const fx = fixture(true);
    tamper(fx.path, rewriteHistory);
    assert.ok(has(verifyCodes(fx), 'SIGNATURE_INVALID'));
  });

  it('truncating the newest rows passes on its own but fails against a kept head', () => {
    const fx = fixture();
    tamper(fx.path, (db) => {
      db.exec("DELETE FROM cites WHERE owner_ref = 'proposal:3'");
      db.exec('DELETE FROM txn_packets WHERE proposal_id = 3');
      db.exec('DELETE FROM proposals WHERE id = 3');
      db.exec('DELETE FROM journal WHERE seq = (SELECT max(seq) FROM journal)');
    });
    assert.deepEqual(verifyCodes(fx), []);
    assert.ok(has(verifyCodes(fx, { expectedHead: fx.head }), 'HEAD_NOT_FOUND'));
  });

  it('a malformed expected head is a usage error', () => {
    const fx = fixture();
    const b = fx.reopen();
    assert.throws(() => b.verify({ expectedHead: 'xyz' }), { code: 'INVALID_INPUT' });
    assert.ok(b.verify({ expectedHead: fx.head.toUpperCase() }).ok);
    b.close();
  });
});

