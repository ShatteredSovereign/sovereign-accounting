import { strict as assert } from 'node:assert';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, it } from 'node:test';
import { Books } from '../src/core/index.ts';
import { detectMediaType } from '../src/core/source-docs.ts';
import { smallBooks, tempDir } from './helpers.ts';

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

describe('upgrading P0 books', () => {
  it('a books file made before migration 2 gets it on open and still verifies', () => {
    const { books: b, path, src } = smallBooks();
    b.close();
    // Turn the file back into what P0 wrote: no extractions table, migration 2 not recorded.
    const db = new DatabaseSync(path);
    for (const t of ['extractions_no_update', 'extractions_no_delete', 'extractions_with_event', 'migrations_no_delete']) db.exec('DROP TRIGGER ' + t);
    db.exec('DROP TABLE extractions');
    db.exec('DELETE FROM migrations WHERE id = 2');
    db.exec("CREATE TRIGGER migrations_no_delete BEFORE DELETE ON migrations BEGIN SELECT RAISE(ABORT, 'append-only: migrations'); END");
    db.close();
    const reopened = Books.open(path);
    assert.equal(reopened.verify().ok, true, JSON.stringify(reopened.verify().problems));
    reopened.recordExtraction({ source: src, extractor: 'x@1', profile: 'p', rowCount: 0, proposals: null, checks: {} }, 'bot');
    assert.equal(reopened.verify().ok, true);
    reopened.close();
    const check = new DatabaseSync(path);
    assert.deepEqual(check.prepare('SELECT id, name FROM migrations ORDER BY id').all().map((m) => [Number(m.id), m.name]), [[1, 'p0-bookkeeping-core'], [2, 'p1-intake-extractions']]);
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
