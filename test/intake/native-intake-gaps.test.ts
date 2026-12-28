/**
 * PLUG Cases 01-07 native intake regressions: alternate date headers, both
 * credit-card sign conventions, external-id dedupe, PDF statements, and
 * brokerage/crypto CSVs.
 */
import { strict as assert } from 'node:assert';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { main, type Io } from '../../src/cli/main.ts';
import { Books } from '../../src/core/index.ts';
import { parseBankDate } from '../../src/intake/bank-csv/dates.ts';
import { parseBankCsv } from '../../src/intake/bank-csv/parse.ts';
import {
  detectCardSignConvention,
  parseCardSignOption,
} from '../../src/intake/card-sign.ts';
import {
  intake,
  parseCardStatementText,
  readCardPdfStatement,
  stitchFragmentedCardText,
} from '../../src/intake/index.ts';
import { counterClock, tempDir } from '../helpers.ts';

function pdfEscape(s: string): string {
  return s.replaceAll('\\', '\\\\').replaceAll('(', '\\(').replaceAll(')', '\\)');
}

function pdfWithLines(lines: readonly string[]): Uint8Array {
  const ops = lines.map((l) => `(${pdfEscape(l)}) Tj`).join('\n');
  return new TextEncoder().encode(`%PDF-1.4\n1 0 obj\n<< /Length ${String(ops.length)} >>\nstream\n${ops}\nendstream\nendobj\n%%EOF\n`);
}

function pdfWithPositionedColumns(rows: readonly (readonly string[])[]): Uint8Array {
  const parts = [
    'BT',
    '/F1 10 Tf',
    '50 700 Td (SYNTHETIC CARD STATEMENT) Tj',
    '0 -14 Td (Opening/Closing Date: 12/16/2025 - 01/15/2026) Tj',
  ];
  for (const row of rows) {
    parts.push(`0 -14 Td (${pdfEscape(row[0] ?? '')}) Tj`);
    for (let i = 1; i < row.length; i += 1) {
      parts.push(`40 0 Td (${pdfEscape(row[i] ?? '')}) Tj`);
    }
  }
  parts.push('ET');
  const stream = parts.join('\n');
  const objs = [
    '1 0 obj<< /Type /Catalog /Pages 2 0 R >>endobj\n',
    '2 0 obj<< /Type /Pages /Kids [3 0 R] /Count 1 >>endobj\n',
    '3 0 obj<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>endobj\n',
    `4 0 obj<< /Length ${String(stream.length)} >>stream\n${stream}\nendstream\nendobj\n`,
    '5 0 obj<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>endobj\n',
  ];
  let pdf = '%PDF-1.4\n';
  const offsets = [0];
  for (const obj of objs) {
    offsets.push(pdf.length);
    pdf += obj;
  }
  const xref = pdf.length;
  pdf += `xref\n0 ${String(objs.length + 1)}\n0000000000 65535 f \n`;
  for (const off of offsets.slice(1)) pdf += `${String(off).padStart(10, '0')} 00000 n \n`;
  pdf += `trailer<< /Size ${String(objs.length + 1)} /Root 1 0 R >>\nstartxref\n${String(xref)}\n%%EOF\n`;
  return new TextEncoder().encode(pdf);
}

function cardBooks() {
  const dir = tempDir();
  const b = Books.create(join(dir, 'books.sqlite'), { name: 'Native Intake Co. (SYNTHETIC)' }, { clock: counterClock() });
  b.addActor({ handle: 'sam', kind: 'human', displayName: 'Sam Test' });
  b.addActor({ handle: 'bot', kind: 'agent', displayName: 'Intake agent' });
  b.addAccount({ number: '2100', name: 'Credit card', class: 'L' }, 'sam');
  b.addAccount({ number: '1200', name: 'Brokerage cash', class: 'A' }, 'sam');
  b.addAccount({ number: '9999', name: 'Suspense', class: 'X' }, 'sam');
  const drop = join(dir, 'drop');
  mkdirSync(drop);
  return { b, drop };
}

function cardLines(books: Books): [string, string][] {
  return books.proposals('open').map((p) => {
    const card = p.entry.lines.find((l) => l.account === '2100');
    return [p.entry.memo, card?.amountCents ?? ''];
  });
}

describe('alternate CSV date headers', () => {
  const headers = [
    'txn_date', 'transaction_date', 'trans_date', 'post_date', 'posting_date',
    'posted_date', 'trade_date', 'settlement_date', 'timestamp', 'date',
  ];
  for (const header of headers) {
    it(`reads a card CSV whose date column is ${header}`, () => {
      const stamp = header === 'timestamp' ? '2026-01-03T12:34:56Z' : '2026-01-03';
      const st = parseBankCsv(Buffer.from(`${header},description,amount\n${stamp},SYNTHETIC SHOP,-45.00\n`));
      assert.equal(st.rows.length, 1);
      assert.equal(st.rows[0]?.date, '2026-01-03');
      assert.equal(st.rows[0]?.amountCents, -4500n);
    });
  }

  it('reads an ISO timestamp prefix and still refuses a US date with a clock time', () => {
    assert.equal(parseBankDate('2026-01-03T12:00:00Z', 'ymd'), '2026-01-03');
    assert.equal(parseBankDate('2026-01-03 08:15:00', 'mdy'), '2026-01-03');
    assert.throws(() => parseBankDate('01/02/2025 10:00', 'mdy'), /not a date/);
  });

  it('sa intake proposes rows from a txn_date card CSV', () => {
    const { b, drop } = cardBooks();
    writeFileSync(join(drop, 'card.csv'), 'txn_date,merchant,amount\n2026-01-03,SYNTHETIC SHOP,-45.00\n');
    const [item] = intake(b, join(drop, 'card.csv'), { by: 'bot', bankAccount: '2100', offsetAccount: '9999' });
    assert.equal(item?.proposals?.first, 1);
    assert.equal(b.proposals('open').length, 1);
    assert.equal(b.proposals('open')[0]?.entry.date, '2026-01-03');
  });
});

describe('credit-card sign conventions', () => {
  it('detects negative-charge and positive-charge feeds from payments and purchases', () => {
    assert.equal(detectCardSignConvention([
      { amountCents: -4500n, description: 'SYNTHETIC SHOP' },
      { amountCents: 50000n, description: 'AUTOPAY PAYMENT THANK YOU' },
    ]), 'charge-negative');
    assert.equal(detectCardSignConvention([
      { amountCents: 4500n, description: 'SYNTHETIC SHOP' },
      { amountCents: -50000n, description: 'PAYMENT THANK YOU' },
    ]), 'charge-positive');
    assert.equal(detectCardSignConvention([
      { amountCents: 4500n, description: 'SHOP', typeText: 'Sale' },
      { amountCents: -50000n, description: 'AUTOPAY', typeText: 'Payment' },
    ]), 'charge-positive');
    assert.equal(parseCardSignOption('charge-negative'), 'charge-negative');
    assert.equal(parseCardSignOption(undefined), 'auto');
    assert.throws(() => parseCardSignOption('sideways'), /card-sign/);
  });

  it('posts negative-charge purchases as card credits and payments as card debits', () => {
    const { b, drop } = cardBooks();
    writeFileSync(join(drop, 'neg.csv'), [
      'txn_date,description,amount',
      '2026-01-03,SYNTHETIC OFFICE CHARGE,-42.10',
      '2026-01-08,SYNTHETIC CARD REFUND,10.00',
      '2026-01-10,SYNTHETIC AUTOPAY PAYMENT,32.10',
    ].join('\n'));
    intake(b, join(drop, 'neg.csv'), { by: 'bot', bankAccount: '2100', offsetAccount: '9999' });
    assert.deepEqual(cardLines(b), [
      ['SYNTHETIC OFFICE CHARGE', '-4210'],
      ['SYNTHETIC CARD REFUND', '1000'],
      ['SYNTHETIC AUTOPAY PAYMENT', '3210'],
    ]);
    for (const prop of b.proposals('open')) {
      const ref = `proposal:${String(prop.id)}`;
      b.sign({ subject: ref, role: 'approver', statement: 'checked', contentHash: b.subject(ref).contentHash }, 'sam');
      b.post(prop.id, 'sam');
    }
    assert.equal(b.trialBalance().rows.find((r) => r.account === '2100'), undefined);
  });

  it('posts positive-charge purchases as card credits and payments as card debits', () => {
    const { b, drop } = cardBooks();
    writeFileSync(join(drop, 'pos.csv'), [
      'date,description,amount,type',
      '2026-01-03,SYNTHETIC OFFICE CHARGE,42.10,Sale',
      '2026-01-08,SYNTHETIC CARD REFUND,-10.00,Return',
      '2026-01-10,SYNTHETIC AUTOPAY PAYMENT,-32.10,Payment',
    ].join('\n'));
    intake(b, join(drop, 'pos.csv'), { by: 'bot', bankAccount: '2100', offsetAccount: '9999' });
    assert.deepEqual(cardLines(b), [
      ['SYNTHETIC OFFICE CHARGE', '-4210'],
      ['SYNTHETIC CARD REFUND', '1000'],
      ['SYNTHETIC AUTOPAY PAYMENT', '3210'],
    ]);
  });

  it('honours --card-sign when the feed would otherwise be ambiguous', async () => {
    const { b, drop } = cardBooks();
    const booksPath = join(drop, '..', 'books.sqlite');
    writeFileSync(join(drop, 'charges.csv'), 'date,description,amount\n2026-01-03,SYNTHETIC SHOP,-12.00\n');
    const out: string[] = [];
    const err: string[] = [];
    const io: Io = { out: (s) => out.push(s), err: (s) => err.push(s), interactive: false, prompt: () => Promise.resolve('') };
    assert.equal(await main([
      'intake', join(drop, 'charges.csv'), '--as', 'bot', '--bank-account', '2100', '--offset-account', '9999',
      '--card-sign', 'charge-negative', '--books', booksPath,
    ], io), 0);
    assert.deepEqual(b.proposals('open')[0]?.entry.lines.map((l) => l.amountCents), ['-1200', '1200']);
    const bad = await main([
      'intake', join(drop, 'charges.csv'), '--as', 'bot', '--card-sign', 'sideways', '--books', booksPath,
    ], io);
    assert.equal(bad, 2);
    assert.match(err.join('\n'), /card-sign/);
  });
});

describe('external transaction id dedupe', () => {
  it('keeps look-alike rows with distinct transaction_id values', () => {
    const { b, drop } = cardBooks();
    writeFileSync(join(drop, 'lookalike.csv'), [
      'date,description,amount,transaction_id',
      '2026-01-03,COFFEE,-4.50,TXN-A',
      '2026-01-03,COFFEE,-4.50,TXN-B',
    ].join('\n'));
    intake(b, join(drop, 'lookalike.csv'), { by: 'bot', bankAccount: '2100', offsetAccount: '9999' });
    assert.equal(b.proposals('open').length, 2);
  });

  it('skips overlapping exports that repeat the same transaction_id', () => {
    const { b, drop } = cardBooks();
    writeFileSync(join(drop, 'jan.csv'), 'date,description,amount,txn_id\n2026-01-03,COFFEE,-4.50,TXN-A\n');
    writeFileSync(join(drop, 'feb.csv'), [
      'date,description,amount,fitid',
      '2026-01-03,COFFEE,-4.50,TXN-A',
      '2026-01-04,TEA,-3.00,TXN-C',
    ].join('\n'));
    intake(b, join(drop, 'jan.csv'), { by: 'bot', bankAccount: '2100', offsetAccount: '9999' });
    const second = intake(b, join(drop, 'feb.csv'), { by: 'bot', bankAccount: '2100', offsetAccount: '9999' });
    assert.deepEqual(b.proposals('open').map((p) => p.entry.memo), ['COFFEE', 'TEA']);
    assert.match(second[0]?.notes.join('\n') ?? '', /already ingested/);
  });

  it('keeps two identical same-day rows when the file printed no transaction id', () => {
    const { b, drop } = cardBooks();
    writeFileSync(join(drop, 'coffees.csv'), 'date,description,amount\n2026-01-05,COFFEE,-4.50\n2026-01-05,COFFEE,-4.50\n');
    intake(b, join(drop, 'coffees.csv'), { by: 'bot', bankAccount: '2100', offsetAccount: '9999' });
    assert.equal(b.proposals('open').length, 2);
    writeFileSync(join(drop, 'coffees-overlap.csv'), 'date,description,amount\n2026-01-05,COFFEE,-4.50\n2026-01-05,COFFEE,-4.50\n');
    intake(b, join(drop, 'coffees-overlap.csv'), { by: 'bot', bankAccount: '2100', offsetAccount: '9999' });
    assert.equal(b.proposals('open').length, 2);
  });

  it('treats reference_id and id as external identity columns', () => {
    const byRef = parseBankCsv(Buffer.from('date,description,amount,reference_id\n2026-01-03,A,-1.00,R1\n2026-01-03,A,-1.00,R2\n'));
    assert.deepEqual(byRef.rows.map((r) => r.externalId), ['R1', 'R2']);
    const byId = parseBankCsv(Buffer.from('date,description,amount,id\n2026-01-03,A,-1.00,ID1\n'));
    assert.equal(byId.rows[0]?.externalId, 'ID1');
  });
});

describe('PDF card statements and brokerage or crypto CSVs', () => {
  it('parses MM/DD, MM/DD/YYYY, ISO dates, category columns, and Nov-Jan rollover', () => {
    const text = [
      'SYNTHETIC VISA CREDIT CARD',
      'Statement Period: 12/16/2025 to 01/15/2026',
      '12/28 12/29 SYNTHETIC OFFICE SUPPLY 45.67 Shopping',
      '12/31/2025 01/02/2026 SYNTHETIC CLOUD HOSTING 120.00',
      '2026-01-03 2026-01-04 SYNTHETIC FUEL MART 32.10',
      '01/08 01/08 AUTOMATIC PAYMENT THANK YOU -500.00',
    ].join('\n');
    const st = parseCardStatementText(text);
    assert.equal(st.errors.length, 0, JSON.stringify(st.errors));
    assert.equal(st.closingDate, '2026-01-15');
    assert.deepEqual(st.rows.map((r) => [r.txnDate, String(r.amountCents)]), [
      ['2025-12-28', '-4567'],
      ['2025-12-31', '-12000'],
      ['2026-01-03', '-3210'],
      ['2026-01-08', '50000'],
    ]);
  });

  it('stitches fragmented PDF text and reads a positioned column statement', () => {
    const fragmented = [
      'SYNTHETIC VISA',
      'Closing Date: 01/15/2026',
      '12/28',
      '12/29',
      'SYNTHETIC OFFICE SUPPLY',
      '45.67',
    ].join('\n');
    assert.match(stitchFragmentedCardText(fragmented), /12\/28 12\/29 SYNTHETIC OFFICE SUPPLY 45.67/);
    const pdf = pdfWithPositionedColumns([
      ['12/28', '12/29', 'SYNTHETIC OFFICE SUPPLY', '45.67'],
      ['01/08', '01/08', 'AUTOMATIC PAYMENT THANK YOU', '-500.00'],
    ]);
    const read = readCardPdfStatement(pdf);
    assert.equal(read.statement.rows.length, 2);
    assert.equal(read.statement.rows[0]?.txnDate, '2025-12-28');
    assert.equal(read.statement.rows[0]?.amountCents, -4567n);
    assert.equal(read.statement.rows[1]?.amountCents, 50000n);

    const negative = parseCardStatementText([
      'SYNTHETIC VISA CREDIT CARD',
      'Closing Date: 01/15/2026',
      '01/03 01/04 SYNTHETIC FUEL MART -32.10',
      '01/08 01/08 AUTOMATIC PAYMENT THANK YOU 500.00',
    ].join('\n'));
    assert.deepEqual(negative.rows.map((r) => String(r.amountCents)), ['-3210', '50000']);
  });

  it('sa intake proposes PDF card rows across a Nov-Dec-Jan statement', () => {
    const { b, drop } = cardBooks();
    writeFileSync(join(drop, 'stmt.pdf'), pdfWithLines([
      'SYNTHETIC VISA CREDIT CARD',
      'Opening/Closing Date: 2025-12-16 - 2026-01-15',
      '12/28 12/29 SYNTHETIC OFFICE SUPPLY 45.67',
      '01/03 01/04 SYNTHETIC FUEL MART 32.10',
      '01/08 01/08 AUTOMATIC PAYMENT THANK YOU -500.00',
    ]));
    const [item] = intake(b, join(drop, 'stmt.pdf'), { by: 'bot', bankAccount: '2100', offsetAccount: '9999' });
    assert.equal(item?.status, 'added');
    assert.equal(b.proposals('open').length, 3);
    assert.deepEqual(b.proposals('open').map((p) => p.entry.date).sort(), ['2025-12-28', '2026-01-03', '2026-01-08']);
    assert.deepEqual(cardLines(b).map(([, amt]) => amt).sort(), ['-3210', '-4567', '50000']);
  });

  it('reads brokerage trade CSVs and proposes the cash amount to suspense', () => {
    const { b, drop } = cardBooks();
    writeFileSync(join(drop, 'trades.csv'), [
      'trade_date,symbol,action,quantity,price,net_amount',
      '2026-01-03,SYN,BUY,10,12.50,-125.00',
      '2026-01-06,SYN,SELL,4,13.00,52.00',
    ].join('\n'));
    const st = parseBankCsv(Buffer.from([
      'trade_date,symbol,action,quantity,price,net_amount',
      '2026-01-03,SYN,BUY,10,12.50,-125.00',
    ].join('\n')));
    assert.equal(st.label, 'Generic brokerage CSV');
    assert.equal(st.rows[0]?.amountCents, -12500n);
    assert.match(st.rows[0]?.description ?? '', /symbol SYN/);
    intake(b, join(drop, 'trades.csv'), { by: 'bot', bankAccount: '1200', offsetAccount: '9999' });
    assert.equal(b.proposals('open').length, 2);
    assert.equal(b.proposals('open')[0]?.entry.lines.find((l) => l.account === '9999')?.amountCents, '12500');
    assert.match(b.proposals('open')[0]?.entry.memo ?? '', /action BUY/);
  });

  it('reads crypto CSVs with timestamp, tx hash, and usd_value rather than coin quantity', () => {
    const csv = [
      'timestamp,tx_hash,asset,amount,usd_value,fee_usd',
      '2026-01-03T12:00:00Z,0xabc123,BTC,0.01000000,450.00,1.25',
      '2026-01-04T09:00:00Z,0xdef456,ETH,1.50000000,-3000.00,2.00',
    ].join('\n');
    const st = parseBankCsv(Buffer.from(csv));
    assert.equal(st.label, 'Generic crypto CSV');
    assert.equal(st.rows[0]?.date, '2026-01-03');
    assert.equal(st.rows[0]?.amountCents, 45000n);
    assert.equal(st.rows[0]?.externalId, '0xabc123');
    assert.match(st.rows[0]?.description ?? '', /asset BTC/);
    const { b, drop } = cardBooks();
    writeFileSync(join(drop, 'chain.csv'), csv);
    intake(b, join(drop, 'chain.csv'), { by: 'bot', bankAccount: '1200', offsetAccount: '9999' });
    assert.equal(b.proposals('open').length, 2);
    assert.equal(b.proposals('open')[1]?.entry.lines.find((l) => l.account === '1200')?.amountCents, '-300000');
  });
});
