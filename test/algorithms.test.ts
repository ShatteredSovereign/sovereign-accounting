
/**
 * Crypto-agility: every journal row and sign-off names its format version and algorithms, and
 * verify refuses any identifier it does not know instead of assuming the current one.
 */
import { strict as assert } from 'node:assert';
import { generateKeyPairSync, sign as cryptoSign } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { describe, it } from 'node:test';
import { Books } from '../src/core/index.ts';
import { eventHash, GENESIS } from '../src/core/journal.ts';
import { signoffMessage } from '../src/core/signing.ts';
import { codes, smallBooks, tamper } from './helpers.ts';

const shape = (rows: Record<string, unknown>[]) => rows.map((r) => Object.values(r).map((v) => (typeof v === 'bigint' ? Number(v) : v)));

describe('algorithm identifiers', () => {
  it('new journal rows and sign-offs record their format version and algorithms', () => {
    const s = smallBooks();
    const kim = generateKeyPairSync('ed25519');
    s.books.addActor({ handle: 'kim', kind: 'human', displayName: 'Kim', publicKey: kim.publicKey });
    const ref = 'tb:2025-12-31';
    s.books.sign({ subject: ref, role: 'reviewer', statement: 'ok', contentHash: s.books.subject(ref).contentHash }, 'alex');
    s.books.sign({ subject: ref, role: 'approver', statement: 'ok', contentHash: s.books.subject(ref).contentHash, privateKey: kim.privateKey }, 'kim');
    assert.ok(s.books.verify().ok);
    s.books.close();
    const db = new DatabaseSync(s.path);
    assert.deepEqual(shape(db.prepare('SELECT DISTINCT chain_ver, hash_alg FROM journal').all()), [[1, 'sha256']]);
    assert.deepEqual(
      shape(db.prepare('SELECT signoff_ver, hash_alg, sig_alg, signature IS NULL AS unsigned FROM signoffs ORDER BY id').all()),
      [[1, 'sha256', 'none', 1], [1, 'sha256', 'ed25519', 0]],
    );
    db.close();
  });

  it('hashing refuses a format version or algorithm it does not know', () => {
    const base = { seq: 1, ts: 't', actorId: 1, type: 'x', ref: 'x', payload: {}, chainVer: 1, hashAlg: 'sha256' };
    assert.equal(eventHash(GENESIS, base).length, 32);
    assert.throws(() => eventHash(GENESIS, { ...base, hashAlg: 'sha384' }), /unknown/);
    assert.throws(() => eventHash(GENESIS, { ...base, chainVer: 2 }), /unknown/);
  });

  it('an unknown hash algorithm or chain format on a journal row is refused', () => {
    for (const [col, val] of [['hash_alg', "'md5'"], ['hash_alg', "'SHA256'"], ['hash_alg', "''"], ['chain_ver', '2'], ['chain_ver', '0']] as const) {
      const s = smallBooks();
      s.books.close();
      tamper(s.path, (db) => db.exec('UPDATE journal SET ' + col + ' = ' + val + ' WHERE seq = 3'));
      const b = Books.open(s.path);
      const c = codes(b);
      b.close();
      assert.ok(c.includes('CHAIN_ALG_UNKNOWN'), col + '=' + val + ': ' + c.join(', '));
    }
  });

  it('an unknown or contradictory algorithm on a sign-off is refused', () => {
    const cases: [string, string, string][] = [
      ['sig_alg', "'rsa'", 'SIGNOFF_ALG_UNKNOWN'],
      ['hash_alg', "'sha3-256'", 'SIGNOFF_ALG_UNKNOWN'],
      ['signoff_ver', '7', 'SIGNOFF_ALG_UNKNOWN'],
      ['sig_alg', "'ed25519'", 'SIGNOFF_ALG_MISMATCH'],
    ];
    for (const [col, val, want] of cases) {
      const s = smallBooks();
      const ref = 'tb:2025-12-31';
      s.books.sign({ subject: ref, role: 'reviewer', statement: 'ok', contentHash: s.books.subject(ref).contentHash }, 'alex');
      s.books.close();
      tamper(s.path, (db) => db.exec('UPDATE signoffs SET ' + col + ' = ' + val));
      const b = Books.open(s.path);
      const c = codes(b);
      b.close();
      assert.ok(c.includes(want), col + '=' + val + ': ' + c.join(', '));
      assert.ok(c.includes('ROW_CHANGED'), 'journal replay sees the edited sign-off row: ' + c.join(', '));
    }
  });

  it('a key-signed sign-off that claims to be unsigned, with its signature removed, is refused', () => {
    const s = smallBooks();
    const kim = generateKeyPairSync('ed25519');
    s.books.addActor({ handle: 'kim', kind: 'human', displayName: 'Kim', publicKey: kim.publicKey });
    const ref = 'tb:2025-12-31';
    s.books.sign({ subject: ref, role: 'approver', statement: 'ok', contentHash: s.books.subject(ref).contentHash, privateKey: kim.privateKey }, 'kim');
    s.books.close();
    tamper(s.path, (db) => db.exec("UPDATE signoffs SET signature = NULL, sig_alg = 'ed25519'"));
    const b = Books.open(s.path);
    const c = codes(b);
    b.close();
    assert.ok(c.includes('SIGNOFF_ALG_MISMATCH'), c.join(', '));
  });

  it('a signature over the old message, without the identifiers, does not verify', () => {
    const s = smallBooks();
    const kim = generateKeyPairSync('ed25519');
    s.books.addActor({ handle: 'kim', kind: 'human', displayName: 'Kim', publicKey: kim.publicKey });
    const ref = 'tb:2025-12-31';
    s.books.sign({ subject: ref, role: 'approver', statement: 'ok', contentHash: s.books.subject(ref).contentHash, privateKey: kim.privateKey }, 'kim');
    assert.ok(s.books.verify().ok);
    s.books.close();
    tamper(s.path, (db) => {
      const r = db.prepare('SELECT content_hash, head_hash FROM signoffs').get();
      const old = Buffer.concat([Buffer.from('sovereign-accounting/signoff/v1\n'), Buffer.from(r?.content_hash as Uint8Array), Buffer.from(r?.head_hash as Uint8Array)]);
      db.prepare('UPDATE signoffs SET signature = ?').run(cryptoSign(null, old, kim.privateKey));
    });
    const b = Books.open(s.path);
    const c = codes(b);
    b.close();
    assert.ok(c.includes('SIGNATURE_INVALID'), c.join(', '));
  });

  it('the signed bytes name the format and both algorithms', () => {
    const m = signoffMessage({ signoffVer: 1, hashAlg: 'sha256', sigAlg: 'ed25519' }, Buffer.alloc(32, 1), Buffer.alloc(32, 2)).toString('latin1');
    assert.ok(m.startsWith('sovereign-accounting/signoff/v1/sha256/ed25519\n'));
  });
});
