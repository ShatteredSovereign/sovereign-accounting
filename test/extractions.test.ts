import { strict as assert } from 'node:assert';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, it } from 'node:test';
import { Books } from '../src/core/index.ts';
import { detectMediaType } from '../src/core/source-docs.ts';
import { type Json } from '../src/core/canonical.ts';
import { eventHash, GENESIS } from '../src/core/journal.ts';
import { codes, smallBooks, tamper, tempDir } from './helpers.ts';

describe('extractions in the core', () => {
  it('validates its input, is journaled and is replayed by verify', () => {
    const { books: b, src } = smallBooks();
    const base = { source: src, extractor: 'x@1', profile: 'p', rowCount: 0, proposals: null, checks: {} };
    assert.throws(() => b.recordExtraction({ ...base, extractor: '' }, 'bot'), /extractor must not be empty/);
    assert.throws(() => b.recordExtraction({ ...base, rowCount: -1 }, 'bot'), /rowCount/);
    assert.throws(() => b.recordExtraction({ ...base, rowCount: 1.5 }, 'bot'), /rowCount/);
    assert.throws(() => b.recordExtraction({ ...base, proposals: { first: 2, last: 1 } }, 'bot'), /first <= last/);
    assert.throws(() => b.recordExtraction({ ...base, proposals: { first: 1, last: 1 } }, 'bot'), /no proposal:1/);
    assert.throws(() => b.recordExtraction({ ...base, source: 'S-0099' }, 'bot'), /no source S-0099/);
    assert.throws(() => b.recordExtraction(base, 'nobody'), /nobody/);
    const head = b.head().seq;
    const x = b.recordExtraction({ ...base, checks: { note: 'none', lines: [1, 2] } }, 'bot');
    assert.equal(b.head().seq, head + 1, 'one journal event');
    assert.equal(x.proposals, null);
    assert.deepEqual(x.checks, { lines: [1, 2], note: 'none' });
    assert.equal(x.recordedBy, 'bot');
    assert.match(x.recordedAt, /^2026-/);
    assert.deepEqual(b.extractions().map((e) => e.id), [1]);
    assert.deepEqual(b.extractions(src).map((e) => e.id), [1]);
    assert.deepEqual(b.extractions('S-0002'), []);
    assert.equal(b.verify().ok, true);
  });

  it('finds sources by hash and by original name', () => {
    const { books: b, src } = smallBooks();
    assert.equal(b.sourceBySha256(b.source(src).sha256)?.displayNo, src);
    assert.equal(b.sourceBySha256('0'.repeat(64)), null);
    assert.throws(() => b.sourceBySha256('XYZ'), /64 lowercase hex/);
    assert.deepEqual(b.sourcesNamed('statement.csv').map((s) => s.displayNo), [src]);
    assert.deepEqual(b.sourcesNamed('other.csv'), []);
  });
});

describe('extraction format and algorithm identifiers', () => {
  function withExtraction() {
    const s = smallBooks();
    s.books.recordExtraction({ source: s.src, extractor: 'x@1', profile: 'p', rowCount: 0, proposals: null, checks: {} }, 'bot');
    const x = s.books.extractions()[0]!;
    s.books.close();
    return { ...s, x };
  }

  it('every extraction records its format, hash algorithm and the hash of the bytes it read, inside the hashed payload', () => {
    const { path, x } = withExtraction();
    const b = Books.open(path);
    assert.equal(x.extractionVer, 1);
    assert.equal(x.hashAlg, 'sha256');
    assert.equal(x.sourceHash, b.source(x.source).sha256);
    b.close();
    const db = new DatabaseSync(path);
    const row = db.prepare("SELECT payload FROM journal WHERE type = 'extraction.recorded'").get();
    const payload = JSON.parse(String(row?.payload)) as Record<string, unknown>;
    db.close();
    assert.equal(payload.extractionVer, 1);
    assert.equal(payload.hashAlg, 'sha256');
    assert.equal(payload.sourceHash, x.sourceHash);
  });

  it('an unknown format or algorithm, or a source hash moved onto other bytes, is refused', () => {
    const cases: [string, string, string][] = [
      ['extraction_ver', '2', 'EXTRACTION_ALG_UNKNOWN'],
      ['extraction_ver', '0', 'EXTRACTION_ALG_UNKNOWN'],
      ['hash_alg', "'md5'", 'EXTRACTION_ALG_UNKNOWN'],
      ['hash_alg', "'SHA256'", 'EXTRACTION_ALG_UNKNOWN'],
      ['source_hash', 'zeroblob(32)', 'EXTRACTION_SOURCE'],
    ];
    for (const [col, val, want] of cases) {
      const { path } = withExtraction();
      tamper(path, (db) => db.exec('UPDATE extractions SET ' + col + ' = ' + val));
      const b = Books.open(path);
      const c = codes(b);
      b.close();
      assert.ok(c.includes(want), col + '=' + val + ': ' + c.join(', '));
      assert.ok(c.includes('ROW_CHANGED'), 'replay sees the edited row: ' + c.join(', '));
    }
  });

  it('a rewritten, correctly re-hashed journal that claims an unknown extraction format is still refused', () => {
    const { path } = withExtraction();
    tamper(path, (db) => {
      const rows = db.prepare('SELECT * FROM journal ORDER BY seq').all();
      let prev: Buffer = GENESIS;
      for (const r of rows) {
        let payloadText = String(r.payload);
        if (r.type === 'extraction.recorded') {
          payloadText = payloadText.replace('"extractionVer":1', '"extractionVer":9');
          db.exec('UPDATE extractions SET extraction_ver = 9');
        }
        const e = { seq: Number(r.seq), ts: String(r.ts), actorId: Number(r.actor_id), type: String(r.type), ref: String(r.ref), payload: JSON.parse(payloadText) as Json, chainVer: Number(r.chain_ver), hashAlg: String(r.hash_alg) };
        const hash = eventHash(prev, e);
        db.prepare('UPDATE journal SET prev_hash = ?, hash = ?, payload = ? WHERE seq = ?').run(prev, hash, payloadText, e.seq);
        prev = hash;
      }
    });
    const b = Books.open(path);
    const c = codes(b);
    b.close();
    assert.deepEqual(c, ['EXTRACTION_ALG_UNKNOWN']);
  });
});

describe('verify knows the P1 schema', () => {
  it('dropping any trigger or index on extractions, or adding a column, is SCHEMA_CHANGED', () => {
    const probe = smallBooks();
    probe.books.close();
    const db = new DatabaseSync(probe.path);
    const objects = db.prepare("SELECT type, name FROM sqlite_master WHERE tbl_name = 'extractions' AND type IN ('trigger', 'index') AND sql IS NOT NULL").all();
    db.close();
    assert.ok(objects.length >= 3, 'extractions has triggers and an index: ' + JSON.stringify(objects));
    const edits = [...objects.map((o) => 'DROP ' + String(o.type).toUpperCase() + ' ' + String(o.name)), 'ALTER TABLE extractions ADD COLUMN note TEXT'];
    for (const sql of edits) {
      const s = smallBooks();
      s.books.close();
      const d = new DatabaseSync(s.path);
      d.exec(sql);
      d.close();
      const b = Books.open(s.path);
      const c = codes(b);
      b.close();
      assert.ok(c.includes('SCHEMA_CHANGED'), sql + ': ' + c.join(', '));
    }
  });
});

describe('upgrading P0 books', () => {
  it('a books file made before migration 2 gets it on open and still verifies', () => {
    const { books: b, path, src } = smallBooks();
    b.close();
    // Turn the file back into what P0 wrote: later tables gone, later migrations not recorded.
    const db = new DatabaseSync(path);
    for (const t of [
      'extractions_no_update', 'extractions_no_delete', 'extractions_with_event',
      'period_lock_events_no_update', 'period_lock_events_no_delete', 'period_lock_events_with_event',
      'account_renames_no_update', 'account_renames_no_delete', 'account_renames_with_event',
      'txn_packets_no_update', 'txn_packets_no_delete', 'txn_packets_with_event',
      'milestone_snapshots_no_update', 'milestone_snapshots_no_delete', 'milestone_snapshots_with_event',
      'accrual_reversal_links_no_update', 'accrual_reversal_links_no_delete', 'accrual_reversal_links_with_event',
      'migrations_no_delete',
    ]) db.exec('DROP TRIGGER ' + t);
    db.exec('DROP TABLE extractions');
    db.exec('DROP TABLE period_lock_events');
    db.exec('DROP TABLE account_renames');
    db.exec('DROP TABLE txn_packets');
    db.exec('DROP TABLE milestone_snapshots');
    db.exec('DROP TABLE accrual_reversal_links');
    db.exec('DROP INDEX journal_by_type_ref');
    db.exec('DELETE FROM migrations WHERE id >= 2');
    db.exec("CREATE TRIGGER migrations_no_delete BEFORE DELETE ON migrations BEGIN SELECT RAISE(ABORT, 'append-only: migrations'); END");
    db.close();
    const reopened = Books.open(path);
    assert.equal(reopened.verify().ok, true, JSON.stringify(reopened.verify().problems));
    reopened.recordExtraction({ source: src, extractor: 'x@1', profile: 'p', rowCount: 0, proposals: null, checks: {} }, 'bot');
    assert.equal(reopened.verify().ok, true);
    reopened.close();
    const check = new DatabaseSync(path);
    assert.deepEqual(check.prepare('SELECT id, name FROM migrations ORDER BY id').all().map((m) => [Number(m.id), m.name]), [[1, 'p0-bookkeeping-core'], [2, 'p1-intake-extractions'], [3, 'p2-period-lock-events'], [4, 'p3-account-renames'], [5, 'p4-close-packets']]); // migration 6 is deferred: opening existing books never applies it
    check.close();
  });
});

describe('media type sniffing', () => {
  it('reads the bytes, not the extension, for PDFs and every supported image type', () => {
    const dir = tempDir();
    const cases: [string, number[] | string, string][] = [
      ['a.bin', '%PDF-1.7', 'application/pdf'],
      ['a.csv', [0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10], 'image/png'],
      ['a.txt', [0xff, 0xd8, 0xff, 0xe1], 'image/jpeg'],
      ['a', 'GIF89a', 'image/gif'],
      ['a', [0x49, 0x49, 0x2a, 0x00, 8, 0, 0, 0], 'image/tiff'],
      ['a', [0x4d, 0x4d, 0x00, 0x2a, 0, 0, 0, 8], 'image/tiff'],
      ['a', 'RIFF\u0000\u0000\u0000\u0000WEBPVP8 ', 'image/webp'],
      ['a', '\u0000\u0000\u0000\u0018ftypheic\u0000\u0000', 'image/heic'],
      ['a', '\u0000\u0000\u0000\u0018ftypmif1\u0000\u0000', 'image/heic'],
      ['a', '\u0000\u0000\u0000\u0018ftypisom\u0000\u0000', 'application/octet-stream'],
      ['a', 'RIFF\u0000\u0000\u0000\u0000WAVEfmt ', 'application/octet-stream'],
      ['b.csv', 'a,b\n', 'text/csv'],
      ['b.CSV', 'a,b\n', 'text/csv'],
      ['c.txt', 'hi', 'text/plain'],
      ['tiny', 'R', 'application/octet-stream'],
    ];
    cases.forEach(([name, body, want], i) => {
      const p = join(dir, String(i) + '-' + name);
      writeFileSync(p, typeof body === 'string' ? Buffer.from(body, 'latin1') : Buffer.from(body));
      assert.equal(detectMediaType(p), want, name);
    });
  });
});
