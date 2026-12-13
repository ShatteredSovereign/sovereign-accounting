import { strict as assert } from 'node:assert';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { Books } from '../src/core/index.ts';
import { buildExample } from '../src/example/widget-co.ts';
import { tempDir } from './helpers.ts';

describe('example books', () => {
  it('is deterministic per seed and verifies', () => {
    const a = buildExample(join(tempDir(), 'a'));
    const b = buildExample(join(tempDir(), 'b'));
    const c = buildExample(join(tempDir(), 'c'), { seed: 2 });
    assert.equal(a.head, b.head);
    assert.notEqual(a.head, c.head);
    assert.equal(a.posted, 100);
    assert.equal(a.open, 2);
    const books = Books.open(a.booksPath);
    assert.ok(books.verify().ok);
    assert.ok(books.trialBalance().balanced);
    assert.equal(books.proposals('open').length, 2);
    books.close();
  });
});
