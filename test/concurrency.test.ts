import { strict as assert } from 'node:assert';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { promisify } from 'node:util';
import { describe, it } from 'node:test';
import { Books } from '../src/core/index.ts';
import { smallBooks } from './helpers.ts';

const run = promisify(execFile);
const writer = fileURLToPath(new URL('./fixtures/writer.ts', import.meta.url));

describe('concurrency and crashes', () => {
  it('a second writer waits, then gives up with a clear error instead of forking the chain', () => {
    const { books, path } = smallBooks();
    books.close();
    const other = new DatabaseSync(path);
    other.exec('BEGIN IMMEDIATE');
    const b = Books.open(path, { busyTimeoutMs: 50 });
    assert.throws(() => b.addAccount({ number: '7000', name: 'Locked out', class: 'X' }, 'alex'), /locked|busy/i);
    other.exec('ROLLBACK');
    other.close();
    b.addAccount({ number: '7000', name: 'Now fine', class: 'X' }, 'alex');
    assert.ok(b.verify().ok);
    b.close();
  });

  it('four processes writing at once produce one linear, valid chain', async () => {
    const { books, path } = smallBooks();
    const before = books.head().seq;
    books.close();
    await Promise.all([1, 2, 3, 4].map((w) => run(process.execPath, [writer, path, 'post', '15', `writer${w}`])));
    const b = Books.open(path);
    assert.equal(b.status().entries, 60);
    assert.equal(b.head().seq, before + 60 * 3);
    assert.ok(b.verify().ok);
    b.close();
  });

  it('a process killed in the middle of a batch leaves the books exactly as before it', async () => {
    const { books, path } = smallBooks();
    const before = books.head();
    books.close();
    await assert.rejects(run(process.execPath, [writer, path, 'crash-mid-batch', '20', 'crash']));
    const b = Books.open(path);
    assert.deepEqual(b.head(), before);
    assert.equal(b.proposals('all').length, 0);
    assert.ok(b.verify().ok);
    b.close();
  });
});
