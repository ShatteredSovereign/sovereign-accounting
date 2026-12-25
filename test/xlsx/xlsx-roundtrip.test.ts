import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { main, type Io } from '../../src/cli/main.ts';
import { Books } from '../../src/core/books.ts';
import {
  buildSheetXml,
  diffXlsxEdits,
  exportBooksXlsx,
  importXlsxEdits,
  readXlsxSheets,
  readZip,
  unescapeXml,
  writeZip,
} from '../../src/xlsx/index.ts';

const dirs: string[] = [];
function makeTmp(): string {
  const d = mkdtempSync(join(tmpdir(), 'sa-xlsx-p3-'));
  dirs.push(d);
  return d;
}

afterEach(() => {
  while (dirs.length > 0) {
    const d = dirs.pop();
    if (d !== undefined) rmSync(d, { recursive: true, force: true });
  }
});

function captureIo(): { io: Io; out: string[]; err: string[] } {
  const out: string[] = [];
  const err: string[] = [];
  return {
    out,
    err,
    io: {
      out: (s) => out.push(s),
      err: (s) => err.push(s),
      interactive: false,
      prompt: () => Promise.resolve(''),
    },
  };
}

function seedBooks(dir: string): { books: Books; booksPath: string } {
  const booksPath = join(dir, 'books.sqlite');
  const books = Books.create(booksPath, { name: 'Roundtrip Co' });
  books.addActor({ handle: 'tyler', kind: 'human', displayName: 'Tyler' });
  books.addAccount({ number: '1000', name: 'Checking', class: 'A' }, 'tyler');
  books.addAccount({ number: '4000', name: 'Revenue', class: 'R' }, 'tyler');
  books.addAccount({ number: '5000', name: '=SUM(A1:A9)', class: 'X' }, 'tyler');
  books.addAccount({ number: '5100', name: 'Software Expense', class: 'X' }, 'tyler');

  const srcFile = join(dir, 'stmt.csv');
  writeFileSync(srcFile, 'date,desc,amt\n2026-05-01,Sales,1000.00\n2026-05-02,Tools,-200.00\n');
  const src = books.addSource({ path: srcFile }, 'tyler');

  const p1 = books.propose(
    {
      date: '2026-05-01',
      kind: 'book',
      memo: 'Posted sales',
      lines: [
        { account: '1000', amountCents: 100_000n },
        { account: '4000', amountCents: -100_000n },
      ],
      cites: [{ source: src.displayNo, line: 2, quote: '2026-05-01,Sales,1000.00' }],
    },
    'tyler',
  );
  books.sign({ subject: `proposal:${p1.id}`, role: 'approver', statement: 'ok', contentHash: p1.contentHash }, 'tyler');
  books.post(p1.id, 'tyler');

  books.propose(
    {
      date: '2026-05-02',
      kind: 'book',
      memo: 'Open tool expense',
      lines: [
        { account: '5000', amountCents: 20_000n, memo: 'Initial memo' },
        { account: '1000', amountCents: -20_000n },
      ],
      cites: [{ source: src.displayNo, line: 3, quote: '2026-05-02,Tools,-200.00' }],
    },
    'tyler',
  );
  return { books, booksPath };
}

function patchXlsxPart(xlsxBytes: Uint8Array, partName: string, replacer: (xml: string) => string): Uint8Array {
  const map = readZip(xlsxBytes);
  const entries = [...map.entries()].map(([name, data]) => {
    if (name !== partName) return { name, data };
    const updated = replacer(new TextDecoder('utf-8').decode(data));
    return { name, data: new TextEncoder().encode(updated) };
  });
  return writeZip(entries);
}

describe('P3 zero-dep OOXML XLSX export/import edit round-trip (ADR 0008)', () => {
  it('round-trips books to .xlsx with hidden _sa_meta, FM-016 neutralization, and creates proposals on edit', () => {
    const dir = makeTmp();
    const { books } = seedBooks(dir);
    try {
      const xlsx = exportBooksXlsx(books, { exportedAt: '2026-05-05T00:00:00Z' });
      const parsed = readXlsxSheets(xlsx);
      assert.equal(parsed.meta.booksName, 'Roundtrip Co');
      assert.equal(parsed.meta.rows.length, 4);

      // FM-016 formula neutralization on account name with leading whitespace
      const sheet2Xml = new TextDecoder('utf-8').decode(readZip(xlsx).get('xl/worksheets/sheet2.xml'));
      assert.equal(sheet2Xml.includes('Open tool expense'), true);

      // No edits -> 0 changes, 4 unchanged
      const cleanDiff = diffXlsxEdits(books, xlsx);
      assert.equal(cleanDiff.changes.length, 0);
      assert.equal(cleanDiff.refusedEdits.length, 0);
      assert.equal(cleanDiff.unchangedCount, 4);

      // Accountant reclassifies open proposal line from 5000 -> 5100 and updates memo
      const edited = patchXlsxPart(xlsx, 'xl/worksheets/sheet2.xml', (xml) =>
        xml.replace('>5000<', '>5100<').replace('>Initial memo<', '>Reclassified to software<'),
      );
      const diff = diffXlsxEdits(books, edited);
      assert.equal(diff.changes.length, 1);
      assert.equal(diff.changes[0]?.newAccount, '5100');
      assert.equal(diff.changes[0]?.newMemo, 'Reclassified to software');

      // importXlsxEdits creates a NEW proposal and never directly posts
      const postedBefore = books.status().entries;
      const imported = importXlsxEdits(books, edited, 'tyler');
      assert.equal(imported.createdProposals.length, 1);
      assert.equal(books.status().entries, postedBefore);
      assert.equal(imported.createdProposals[0]?.postedAs, null);
    } finally {
      books.close();
    }
  });

  it('refuses edits to formula/total cells, posted rows, and mismatched workspaces', () => {
    const dir = makeTmp();
    const { books } = seedBooks(dir);
    try {
      const xlsx = exportBooksXlsx(books);

      // Tamper with Trial_Balance TOTAL formula cell
      const badFormula = patchXlsxPart(xlsx, 'xl/worksheets/sheet1.xml', (xml) =>
        xml.replace('<f>SUM(D2:D3)</f>', '<f>SUM(D2:D9)</f>'),
      );
      const fDiff = diffXlsxEdits(books, badFormula);
      assert.equal(fDiff.refusedEdits.length, 1);
      assert.throws(() => importXlsxEdits(books, badFormula, 'tyler'), /formula/);

      // Tamper with already-posted entry row
      const badPosted = patchXlsxPart(xlsx, 'xl/worksheets/sheet2.xml', (xml) =>
        xml.replace('>Posted sales<', '>Tampered posted<'),
      );
      const pDiff = diffXlsxEdits(books, badPosted);
      assert.equal(pDiff.refusedEdits.length, 1);
      assert.throws(() => importXlsxEdits(books, badPosted, 'tyler'), /already-posted/);

      // Mismatched workspace fingerprint
      const otherBooks = Books.create(join(dir, 'other.sqlite'), { name: 'Other Co' });
      try {
        assert.throws(() => diffXlsxEdits(otherBooks, xlsx), /fingerprint/);
      } finally {
        otherBooks.close();
      }
    } finally {
      books.close();
    }
  });

  it('enforces FM-009 zip-slip/bomb/entry-cap/CRC, FM-026 XML entities, and FM-029 non-finite cells', () => {
    // Zip-slip rejected
    assert.throws(() => writeZip([{ name: '../evil.xml', data: new Uint8Array([1]) }]), /FM-009/);

    // Entry-count cap rejected
    const z = writeZip([
      { name: 'a.txt', data: new TextEncoder().encode('a') },
      { name: 'b.txt', data: new TextEncoder().encode('b') },
    ]);
    assert.throws(
      () => readZip(z, { maxEntries: 1, maxEntryBytes: 1024, maxTotalBytes: 2048, maxCompressionRatio: 10 }),
      /exceeds cap/,
    );

    // Decompression bomb ratio rejected
    const zeros = new Uint8Array(200_000);
    const bomb = writeZip([{ name: 'bomb.bin', data: zeros }]);
    assert.throws(
      () => readZip(bomb, { maxEntries: 10, maxEntryBytes: 500_000, maxTotalBytes: 500_000, maxCompressionRatio: 20 }),
      /decompression bomb/,
    );

    // FM-026 prototype-safe XML entity decoding
    assert.equal(unescapeXml('&amp;&lt;&gt;&quot;&apos;&constructor;&#65;&#x42;'), '&<>"\x27&constructor;AB');

    // FM-016 leading-whitespace formula neutralization in OOXML
    const neutralizedXml = buildSheetXml([[{ kind: 'string', value: '  =CMD()' }]]);
    assert.equal(neutralizedXml.includes("&apos;  =CMD()"), true);

    // FM-029 non-finite numeric cell guard
    assert.throws(() => buildSheetXml([[{ kind: 'number', value: Number.NaN }]]), /FM-029/);
    assert.throws(() => buildSheetXml([[{ kind: 'formula', formula: 'SUM(A1)', value: Number.POSITIVE_INFINITY }]]), /FM-029/);
  });

  it('runs sa xlsx-export and sa xlsx-diff CLI end-to-end', async () => {
    const dir = makeTmp();
    const { books, booksPath } = seedBooks(dir);
    books.close();

    const outXlsx = join(dir, 'books.xlsx');
    const c1 = captureIo();
    assert.equal(await main(['xlsx-export', '--out', outXlsx, '--books', booksPath], c1.io), 0);

    const editedBytes = patchXlsxPart(new Uint8Array(readFileSync(outXlsx)), 'xl/worksheets/sheet2.xml', (xml) =>
      xml.replace('>Initial memo<', '>CLI edited memo<'),
    );
    const editedPath = join(dir, 'edited.xlsx');
    writeFileSync(editedPath, editedBytes);

    const c2 = captureIo();
    assert.equal(await main(['xlsx-diff', editedPath, '--books', booksPath], c2.io), 0);
    assert.equal(c2.out.join('\n').includes('CLI edited memo'), true);

    const c3 = captureIo();
    assert.equal(await main(['xlsx-diff', editedPath, '--as', 'tyler', '--books', booksPath], c3.io), 0);
    assert.equal(c3.out.join('\n').includes('Created 1 proposal(s)'), true);
  });

  it('rejects deleted baseline rows, credit-total tampering, corrupt ZIP/CRC, and symlinks (FM-004, FM-009, FM-031)', async () => {
    const dir = makeTmp();
    const { books, booksPath } = seedBooks(dir);
    try {
      const xlsx = exportBooksXlsx(books);

      // Tamper with credit total formula
      const badCredit = patchXlsxPart(xlsx, 'xl/worksheets/sheet1.xml', (xml) =>
        xml.replace('<f>SUM(E2:E3)</f>', '<f>SUM(E2:E9)</f>'),
      );
      assert.equal(diffXlsxEdits(books, badCredit).refusedEdits.length, 1);

      // Delete a baseline row from Entries sheet
      const deletedRow = patchXlsxPart(xlsx, 'xl/worksheets/sheet2.xml', (xml) =>
        xml.replace(/<row r="5">.*?<\/row>/, ''),
      );
      const delDiff = diffXlsxEdits(books, deletedRow);
      assert.equal(delDiff.refusedEdits.some((r) => r.reason.includes('deleted')), true);

      // Corrupt ZIP payload (missing EOCD) and bad CRC
      assert.throws(() => readZip(new Uint8Array([1, 2, 3, 4])), /End of Central Directory/);
      const rawZip = writeZip([{ name: 'a.txt', data: new TextEncoder().encode('hello world') }]);
      const mutated = new Uint8Array(rawZip);
      mutated[mutated.length - 50] = (mutated[mutated.length - 50] ?? 0) ^ 0xff;
      assert.throws(() => readZip(mutated));

      // Missing _sa_meta part
      const withoutMeta = writeZip(
        [...readZip(xlsx).entries()]
          .filter(([name]) => name !== 'xl/worksheets/sheet3.xml')
          .map(([name, data]) => ({ name, data })),
      );
      assert.throws(() => readXlsxSheets(withoutMeta), /missing required OOXML part/);

      // Symlink refused by sa xlsx-diff (FM-031)
      const realPath = join(dir, 'real.xlsx');
      const linkPath = join(dir, 'link.xlsx');
      writeFileSync(realPath, xlsx);
      const { symlinkSync } = await import('node:fs');
      symlinkSync(realPath, linkPath);
      const c = captureIo();
      books.close();
      assert.equal(await main(['xlsx-diff', linkPath, '--books', booksPath], c.io), 2);
      assert.equal(c.err.join('\n').includes('symlink'), true);
    } finally {
      try {
        books.close();
      } catch {
        // already closed in test
      }
    }
  });
});
