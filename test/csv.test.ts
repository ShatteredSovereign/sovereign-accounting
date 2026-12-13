import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';
import { csvCell, decodeText, looksLikeFormula, readCsv, toCsv } from '../src/core/csv.ts';
import { SaError } from '../src/core/errors.ts';

const fields = (text: string) => readCsv(text).map((r) => r.fields);
const lines = (text: string) => readCsv(text).map((r) => r.line);

describe('csv reader', () => {
  it('reads plain, quoted and escaped fields', () => {
    assert.deepEqual(fields('a,b,c\n1,"two, too","say ""hi"""\n'), [['a', 'b', 'c'], ['1', 'two, too', 'say "hi"']]);
  });

  it('handles CRLF, LF and lone CR, and a missing final line break', () => {
    assert.deepEqual(fields('a,b\r\n1,2\r\n'), [['a', 'b'], ['1', '2']]);
    assert.deepEqual(fields('a,b\r1,2\r'), [['a', 'b'], ['1', '2']]);
    assert.deepEqual(fields('a,b\n1,2'), [['a', 'b'], ['1', '2']]);
    assert.deepEqual(lines('a\r\nb\rc\nd'), [1, 2, 3, 4]);
  });

  it('keeps line breaks inside quotes and reports the line each record starts on', () => {
    const r = readCsv('h\n"one\r\ntwo\nthree"\nnext\n');
    assert.deepEqual(r.map((x) => x.fields), [['h'], ['one\r\ntwo\nthree'], ['next']]);
    assert.deepEqual(r.map((x) => x.line), [1, 2, 5]);
  });

  it('strips a byte-order mark and keeps blank lines as records so line numbers stay true', () => {
    assert.deepEqual(fields('\uFEFFa,b\n\n1,2\n'), [['a', 'b'], [''], ['1', '2']]);
    assert.deepEqual(lines('\uFEFFa,b\n\n1,2\n'), [1, 2, 3]);
  });

  it('reads empty fields, a trailing delimiter and an empty file', () => {
    assert.deepEqual(fields(',,\n'), [['', '', '']]);
    assert.deepEqual(fields('a,'), [['a', '']]);
    assert.deepEqual(fields(''), []);
    assert.deepEqual(fields('""'), [['']]);
  });

  it('keeps a quote inside an unquoted field as a literal, as spreadsheets do', () => {
    assert.deepEqual(fields('5" pipe,x\n'), [['5" pipe', 'x']]);
  });

  it('supports another delimiter', () => {
    assert.deepEqual(readCsv('a;b\n1;"x;y"\n', { delimiter: ';' }).map((r) => r.fields), [['a', 'b'], ['1', 'x;y']]);
  });

  it('refuses an unterminated quote and text after a closing quote, naming the line', () => {
    assert.throws(() => readCsv('a\n"never closed\n\n'), (e: unknown) => e instanceof SaError && e.code === 'INVALID_INPUT' && /line 2: a quoted field is never closed/.test(e.message));
    assert.throws(() => readCsv('a\n"x"y,1\n'), /line 2: unexpected text after a closing quote/);
  });

  it('enforces its limits', () => {
    const limits = { maxRecords: 2, maxFields: 3, maxFieldChars: 5 };
    assert.throws(() => readCsv('a\nb\nc\n', { limits }), /more than 2 records/);
    assert.throws(() => readCsv('a,b,c,d\n', { limits }), /more than 3 fields/);
    assert.throws(() => readCsv('abcdef\n', { limits }), /longer than 5/);
    assert.throws(() => readCsv('"abcdefgh"\n', { limits }), /longer than 5/);
    assert.throws(() => readCsv('"ab""cd""ef"\n', { limits }), /longer than 5/);
  });
});

describe('decodeText', () => {
  it('reads UTF-8 with and without a BOM', () => {
    assert.deepEqual(decodeText(Buffer.from('\uFEFFcafé', 'utf8')), { text: 'café', encoding: 'utf-8', bom: true });
    assert.deepEqual(decodeText(Buffer.from('café', 'utf8')), { text: 'café', encoding: 'utf-8', bom: false });
  });
  it('falls back to Windows-1252 for bytes that are not UTF-8', () => {
    const r = decodeText(Buffer.from([0x63, 0x61, 0x66, 0xe9, 0x20, 0x80]));
    assert.equal(r.encoding, 'windows-1252');
    assert.equal(r.text, 'café €');
  });
  it('reads UTF-16LE with a BOM', () => {
    const r = decodeText(Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('a,b\n', 'utf16le')]));
    assert.equal(r.encoding, 'utf-16le');
    assert.equal(r.text, 'a,b\n');
  });
  it('refuses binary (NUL bytes) instead of guessing', () => {
    assert.throws(() => decodeText(Buffer.from([0x61, 0x00, 0x62])), /NUL/);
    assert.throws(() => decodeText(Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('a\u0000', 'utf16le')])), /NUL/);
  });
});

describe('csv writer (formula-injection guard)', () => {
  it('neutralises every formula trigger, including after leading spaces', () => {
    for (const bad of ['=1+1', '+1+1', '-1+1', '@SUM(A1)', '\t=1', '\r=1', '  =cmd', '=HYPERLINK("http://example.invalid")', "+cmd|' /C calc'!A0", '-', '+']) {
      assert.equal(looksLikeFormula(bad), true, bad);
      const cell = csvCell(bad);
      const back = readCsv(cell)[0]?.fields[0];
      assert.equal(back?.startsWith("'"), true, bad + ' -> ' + cell);
      assert.equal(back?.slice(1), bad);
    }
  });

  it('leaves plain numbers, including negatives, numeric', () => {
    for (const ok of ['-12.50', '100', '0.01', '-0', 'Rent', 'a=b', '']) {
      assert.equal(looksLikeFormula(ok), false, ok);
      assert.equal(csvCell(ok), ok === '' ? '' : ok);
    }
  });

  it('quotes cells that need it and writes CRLF rows that read back exactly', () => {
    const rows = [['memo', 'amount'], ['Rent, January', '-1000.00'], ['say "hi"', '1'], ['two\nlines', '2'], [' padded ', '3']];
    const text = toCsv(rows);
    assert.match(text, /\r\n$/);
    assert.deepEqual(readCsv(text).map((r) => r.fields), rows);
  });
});
