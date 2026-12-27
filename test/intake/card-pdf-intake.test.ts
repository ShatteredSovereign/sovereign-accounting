import { strict as assert } from 'node:assert';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { Books } from '../../src/core/index.ts';
import {
  intake,
  parseCardStatementText,
  readCardPdfStatement,
  splitRowsByTaxYear,
} from '../../src/intake/index.ts';
import { parseBankCsv } from '../../src/intake/bank-csv/parse.ts';
import { counterClock, tempDir } from '../helpers.ts';

function pdfEscape(s: string): string {
  return s.replaceAll('\\', '\\\\').replaceAll('(', '\\(').replaceAll(')', '\\)');
}

function makeMultiPagePdf(pages: readonly (readonly string[])[]): Uint8Array {
  const chunks = ['%PDF-1.4\n'];
  pages.forEach((lines, idx) => {
    const ops = [`(Page ${String(idx + 1)}) Tj`, ...lines.map((l) => `(${pdfEscape(l)}) Tj`)].join('\n');
    chunks.push(`${String(idx + 1)} 0 obj\n<< /Length ${String(ops.length)} >>\nstream\n${ops}\nendstream\nendobj\n`);
  });
  chunks.push('%%EOF\n');
  return new TextEncoder().encode(chunks.join(''));
}

const CHASE_PAGE_1 = [
  'CHASE INK BUSINESS CREDIT CARD',
  'Statement Date: 01/15/2026',
  'Opening/Closing Date: 12/16/2025 - 01/15/2026',
  'TRANSACTION DATE POST DATE DESCRIPTION AMOUNT',
  '12/28 12/29 SYNTHETIC OFFICE SUPPLY 45.67',
  '12/31 01/02 SYNTHETIC CLOUD HOSTING 120.00',
];

const CHASE_PAGE_2 = [
  'CHASE INK BUSINESS CREDIT CARD',
  '01/03 01/04 SYNTHETIC FUEL MART 32.10',
  '01/08 01/08 AUTOMATIC PAYMENT THANK YOU -500.00',
  '12/20/2025 01/06/2026 CHECK 1042 PRIOR YEAR RENT 250.00',
];

const UMPQUA_LINES = [
  'UMPQUA BANK VISA',
  'Closing Date: 01/12/2026',
  'Trans Date Post Date Description Amount',
  '12/27/2025 12/29/2025 SYNTHETIC HARDWARE 89.10',
  '01/05/2026 01/06/2026 SYNTHETIC FUEL 42.00',
];

function books() {
  const dir = tempDir();
  const b = Books.create(join(dir, 'books.sqlite'), { name: 'Card PDF Co. (SYNTHETIC)' }, { clock: counterClock() });
  b.addActor({ handle: 'sam', kind: 'human', displayName: 'Sam Test' });
  b.addActor({ handle: 'bot', kind: 'agent', displayName: 'Intake agent' });
  b.addAccount({ number: '2100', name: 'Credit card', class: 'L' }, 'sam');
  b.addAccount({ number: '1010', name: 'Checking', class: 'A' }, 'sam');
  b.addAccount({ number: '9999', name: 'Suspense', class: 'A' }, 'sam');
  const drop = join(dir, 'drop');
  mkdirSync(drop);
  return { b, drop };
}

describe('multi-page PDF credit card intake', () => {
  it('parses Chase Ink and Umpqua Visa rows with txn_date, post_date, and a stable id', () => {
    const chase = parseCardStatementText([...CHASE_PAGE_1, ...CHASE_PAGE_2].join('\n'));
    assert.equal(chase.profile, 'chase-ink');
    assert.equal(chase.errors.length, 0);
    assert.equal(chase.rows.length, 5);
    assert.equal(chase.rows[0]?.txnDate, '2025-12-28');
    assert.equal(chase.rows[0]?.postDate, '2025-12-29');
    assert.equal(chase.rows[0]?.amountCents, -4567n);
    assert.equal(chase.rows[3]?.amountCents, 50000n);
    assert.match(chase.rows[0]?.transactionId ?? '', /^txn:[0-9a-f]{64}$/);

    const umpqua = parseCardStatementText(UMPQUA_LINES.join('\n'));
    assert.equal(umpqua.profile, 'umpqua-visa');
    assert.equal(umpqua.rows[0]?.txnDate, '2025-12-27');
    assert.equal(umpqua.rows[1]?.postDate, '2026-01-06');
  });

  it('reads a multi-page Chase Ink PDF offline and keeps both dates', () => {
    const pdf = makeMultiPagePdf([CHASE_PAGE_1, CHASE_PAGE_2]);
    const read = readCardPdfStatement(pdf);
    assert.equal(read.extractorId, 'built-in-pdf-card');
    assert.equal(read.statement.rows.length, 5);
    assert.equal(read.statement.rows[0]?.page, 1);
    assert.equal(read.statement.rows[2]?.page, 2);
    assert.equal(read.statement.rows[1]?.txnDate, '2025-12-31');
    assert.equal(read.statement.rows[1]?.postDate, '2026-01-02');
  });

  it('splits a Nov-Dec-Jan statement by txn_date and flags prior-year uncleared checks', () => {
    const parsed = parseCardStatementText([...CHASE_PAGE_1, ...CHASE_PAGE_2].join('\n'));
    const split = splitRowsByTaxYear(parsed.rows, 2026);
    assert.equal(split.inYear.length, 2);
    assert.equal(split.priorYear.length, 3);
    assert.equal(split.priorYearCutoff.some((c) => c.reason === 'prior_year_uncleared'), true);
    const check = split.priorYearCutoff.find((c) => c.row.description.includes('CHECK 1042'));
    assert.equal(check?.reason, 'prior_year_uncleared');
    assert.equal(check?.row.txnDate, '2025-12-20');
    assert.equal(check?.row.postDate, '2026-01-06');
  });

  it('sa intake proposes only TY 2026 rows and does not double-count an overlapping PDF', () => {
    const { b, drop } = books();
    const jan = join(drop, 'chase-jan.pdf');
    const overlap = join(drop, 'chase-jan-overlap.pdf');
    writeFileSync(jan, makeMultiPagePdf([CHASE_PAGE_1, CHASE_PAGE_2]));
    writeFileSync(overlap, makeMultiPagePdf([
      ['CHASE INK BUSINESS CREDIT CARD', 'Closing Date: 01/15/2026', '12/31 01/02 SYNTHETIC CLOUD HOSTING 120.00'],
      ['01/03 01/04 SYNTHETIC FUEL MART 32.10', '01/10 01/11 SYNTHETIC NEW CHARGE 18.00'],
    ]));
    const first = intake(b, jan, { by: 'bot', bankAccount: '2100', offsetAccount: '9999', taxYear: 2026 });
    assert.equal(first[0]?.status, 'added');
    assert.equal(b.proposals('open').length, 2);
    assert.deepEqual(b.proposals('open').map((p) => p.entry.date).sort(), ['2026-01-03', '2026-01-08']);
    assert.match(first[0]?.notes.join('\n') ?? '', /prior-year cutoff/);

    const second = intake(b, overlap, { by: 'bot', bankAccount: '2100', offsetAccount: '9999', taxYear: 2026 });
    assert.equal(second[0]?.status, 'added');
    const dates = b.proposals('open').map((p) => p.entry.date).sort();
    assert.deepEqual(dates, ['2026-01-03', '2026-01-08', '2026-01-10']);
    assert.match(second[0]?.notes.join('\n') ?? '', /already ingested/);
    assert.equal(b.verify().ok, true, JSON.stringify(b.verify().problems));
  });

  it('preserves txn_date and post_date on Chase card CSV intake', () => {
    const csv = [
      'Transaction Date,Post Date,Description,Category,Type,Amount,Memo',
      '12/31/2025,01/02/2026,SYNTHETIC CLOUD HOSTING,Shopping,Sale,-120.00,',
      '01/03/2026,01/04/2026,SYNTHETIC FUEL MART,Gas,Sale,-32.10,',
    ].join('\n');
    const st = parseBankCsv(Buffer.from(csv));
    assert.equal(st.rows[0]?.txnDate, '2025-12-31');
    assert.equal(st.rows[0]?.postDate, '2026-01-02');
    assert.equal(st.rows[0]?.date, '2026-01-02');
    assert.notEqual(st.rows[0]?.transactionId, '');

    const { b, drop } = books();
    writeFileSync(join(drop, 'card.csv'), csv);
    writeFileSync(join(drop, 'card-overlap.csv'), [
      'Transaction Date,Post Date,Description,Category,Type,Amount,Memo',
      '12/31/2025,01/02/2026,SYNTHETIC CLOUD HOSTING,Shopping,Sale,-120.00,',
      '01/09/2026,01/10/2026,SYNTHETIC NEW CHARGE,Shopping,Sale,-18.00,',
    ].join('\n'));
    intake(b, join(drop, 'card.csv'), { by: 'bot', bankAccount: '2100', offsetAccount: '9999', taxYear: 2026 });
    assert.equal(b.proposals('open').length, 1);
    assert.equal(b.proposals('open')[0]?.entry.date, '2026-01-03');
    intake(b, join(drop, 'card-overlap.csv'), { by: 'bot', bankAccount: '2100', offsetAccount: '9999', taxYear: 2026 });
    assert.equal(b.proposals('open').length, 2);
  });

  it('treats description case and spacing as the same content hash across files', () => {
    const a = parseCardStatementText('UMPQUA BANK VISA\nClosing Date: 01/12/2026\n01/05/2026 01/06/2026 SYNTHETIC FUEL 42.00');
    const b = parseCardStatementText('UMPQUA BANK VISA\nClosing Date: 01/12/2026\n01/05/2026  01/06/2026  synthetic   fuel  42.00');
    assert.equal(a.rows[0]?.contentHash, b.rows[0]?.contentHash);
    assert.equal(a.rows[0]?.transactionId, b.rows[0]?.transactionId);
  });

  it('refuses a card line whose amount cannot be read, and ignores a receipt PDF', () => {
    const bad = parseCardStatementText('CHASE INK\nClosing Date: 01/15/2026\n01/03 01/04 BROKEN AMOUNT 12.345\n');
    assert.equal(bad.rows.length, 0);

    const { b, drop } = books();
    writeFileSync(join(drop, 'receipt.pdf'), '%PDF-1.4\n% synthetic receipt, not a real PDF body\n');
    const [item] = intake(b, join(drop, 'receipt.pdf'), { by: 'bot', bankAccount: '2100', offsetAccount: '9999' });
    assert.equal(item?.kind, 'pdf');
    assert.equal(item?.proposals, null);
    assert.match(item?.notes.join('\n') ?? '', /OCR comes in a later phase/);
  });
});
