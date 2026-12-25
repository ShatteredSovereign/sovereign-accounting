import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { main, type Io } from '../src/cli/main.ts';
import { Books } from '../src/core/books.ts';
import { parseMoney } from '../src/core/money.ts';
import { detectMediaType, storeSourceFile } from '../src/core/source-docs.ts';
import { escapeIifField, neutralizeFormulaCell } from '../src/export/sanitize.ts';

function makeTempDir(): string {
  return mkdtempSync(join(tmpdir(), 'sa-hardening-'));
}

function makeIo(): { io: Io; out: string[]; err: string[] } {
  const out: string[] = [];
  const err: string[] = [];
  const io: Io = {
    out: (s: string) => { out.push(s); },
    err: (s: string) => { err.push(s); },
    interactive: false,
    prompt: () => Promise.resolve(''),
  };
  return { io, out, err };
}

describe('failure-mode hardening regressions', () => {
  it('rejects Object.prototype command names like constructor and toString in CLI dispatch (FM-026)', async () => {
    for (const cmd of ['constructor', 'toString', 'valueOf', '__proto__']) {
      const { io, err } = makeIo();
      const code = await main([cmd], io);
      assert.equal(code, 2);
      assert.match(err.join(''), /unknown command/);
    }
  });

  it('refuses symlinks and directories in storeSourceFile and detectMediaType (FM-011 / FM-031)', () => {
    const dir = makeTempDir();
    const real = join(dir, 'receipt.txt');
    const link = join(dir, 'link.txt');
    writeFileSync(real, 'hello\n');
    symlinkSync(real, link);
    assert.throws(() => storeSourceFile(dir, link), /symbolic link/);
    assert.throws(() => detectMediaType(link), /symbolic link/);
    assert.throws(() => storeSourceFile(dir, dir), /not a regular file/);
    assert.throws(() => detectMediaType(dir), /not a regular file/);
  });

  it('refuses symlink export targets and writes valid exports atomically without leaving temp files (FM-006 / FM-011 / FM-031)', async () => {
    const dir = makeTempDir();
    const booksPath = join(dir, 'books.sqlite');
    const books = Books.create(booksPath, { name: 'Hardening LLC' });
    books.close();
    const target = join(dir, 'target.csv');
    const link = join(dir, 'link.csv');
    writeFileSync(target, 'keep');
    symlinkSync(target, link);
    const bad = makeIo();
    const code = await main(
      ['export', '--books', booksPath, '--format', 'generic-csv', '--type', 'coa', '--out', link],
      bad.io,
    );
    assert.equal(code, 2);
    assert.match(bad.err.join(''), /symbolic link/);
    assert.equal(readFileSync(target, 'utf8'), 'keep');

    const outFile = join(dir, 'coa.csv');
    const ok = makeIo();
    const okCode = await main(
      ['export', '--books', booksPath, '--format', 'generic-csv', '--type', 'coa', '--out', outFile],
      ok.io,
    );
    assert.equal(okCode, 0);
    assert.equal(readdirSync(dir).filter((f) => f.endsWith('.tmp')).length, 0);
  });

  it('neutralizes leading-whitespace formulas and rejects non-string/NaN/sub-cent amounts (FM-016 / FM-023 / FM-029)', () => {
    assert.equal(neutralizeFormulaCell('  =1+1'), "'  =1+1");
    assert.equal(escapeIifField('a\t=1+1'), 'a =1+1');
    assert.equal(escapeIifField('\t=1+1'), "'=1+1");
    assert.throws(() => parseMoney(Number.NaN), /amount must be text/);
    assert.throws(() => parseMoney('10.005'), /more than two decimals/);
  });
});
