/**
 * PLUG Cases 04, 06 and 07: brokerage/crypto cash columns, 1099-B/DA feeds,
 * Umpqua multi-line PDFs, Chase Ink autopay and txn_id dedupe, and non-card
 * PDFs that must never post to a card liability.
 */
import { strict as assert } from 'node:assert';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { Books } from '../../src/core/index.ts';
import { parseBankCsv } from '../../src/intake/bank-csv/parse.ts';
import { reconstructCardTxnBlocks } from '../../src/intake/card-blocks.ts';
import { explicitCardSignFromText } from '../../src/intake/card-sign.ts';
import {
  intake,
  looksLikeCardStatement,
  parseCardStatementText,
} from '../../src/intake/index.ts';
import { counterClock, tempDir } from '../helpers.ts';

function pdfEscape(s: string): string {
  return s.replaceAll('\\', '\\\\').replaceAll('(', '\\(').replaceAll(')', '\\)');
}

function pdfWithLines(lines: readonly string[]): Uint8Array {
  const ops = lines.map((l) => `(${pdfEscape(l)}) Tj`).join('\n');
  return new TextEncoder().encode(`%PDF-1.4\n1 0 obj\n<< /Length ${String(ops.length)} >>\nstream\n${ops}\nendstream\nendobj\n%%EOF\n`);
}

function books() {
  const dir = tempDir();
  const b = Books.create(join(dir, 'books.sqlite'), { name: 'PLUG Intake Co. (SYNTHETIC)' }, { clock: counterClock() });
  b.addActor({ handle: 'sam', kind: 'human', displayName: 'Sam Test' });
  b.addActor({ handle: 'bot', kind: 'agent', displayName: 'Intake agent' });
  b.addAccount({ number: '2100', name: 'Credit card', class: 'L' }, 'sam');
  b.addAccount({ number: '2110', name: 'Second card', class: 'L' }, 'sam');
  b.addAccount({ number: '1200', name: 'Brokerage cash', class: 'A' }, 'sam');
  b.addAccount({ number: '9999', name: 'Suspense', class: 'X' }, 'sam');
  const drop = join(dir, 'drop');
  mkdirSync(drop);
  return { b, drop };
}

function cardAmount(books: Books, memo: string): string | undefined {
  return books.proposals('open').find((p) => p.entry.memo.includes(memo))
    ?.entry.lines.find((l) => l.account === '2100')?.amountCents;
}

const COINBASE = [
  'txn_id,date,txn_type,asset,quantity,spot_price_usd,gross_usd,fee_usd,net_usd_cash_change,counterparty_or_address,notes',
  'CB-1001,2026-01-03,BUY,BTC,0.01000000,45000.00,450.00,1.25,-451.25,SYNTHETIC DESK,synthetic coinbase buy',
  'CB-1002,2026-01-06,SELL,BTC,0.00400000,46000.00,184.00,0.80,183.20,SYNTHETIC DESK,synthetic coinbase sell',
].join('\n');

const KRAKEN = [
  'txn_id,date,txn_type,asset,quantity,spot_price_usd,gross_usd,fee_usd,net_usd_cash_change,counterparty_or_address,notes',
  'KR-2001,2026-01-04,BUY,ETH,1.50000000,2000.00,3000.00,2.00,-3002.00,SYNTHETIC DESK,synthetic kraken buy',
].join('\n');

const FIDELITY = [
  'txn_id,date,account,action,symbol,quantity,price_usd,commission_fees_usd,net_cash_change_usd,notes',
  'FD-3001,2026-01-03,TAXABLE,BUY,SYN,10,12.50,0.00,-125.00,synthetic fidelity buy',
  'FD-3002,2026-01-07,ROTH,SELL,SYN,4,13.00,0.00,52.00,synthetic fidelity sell',
].join('\n');

const FORM_1099B = [
  'sale_txn_id,symbol,quantity,date_acquired,date_sold,term,basis_reported_to_irs,proceeds_box_1d,cost_basis_box_1e,wash_sale_disallowed_box_1g',
  'SB-4001,SYN,4,2025-02-01,2026-01-07,SHORT,Y,52.00,50.00,0.00',
].join('\n');

const FORM_1099DA = [
  'sale_txn_id,digital_asset,units_sold,date_acquired,date_sold,holding_period,basis_reported_to_irs,net_proceeds_box_1f,cost_basis_box_1g',
  'SD-5001,BTC,0.00400000,2025-06-01,2026-01-06,LONG,Y,183.20,180.00',
].join('\n');

const UMPQUA_MULTILINE = [
  'UMPQUA BUSINESS VISA *4810 - NOV 2025, DEC 2025 & JAN 2026 STATEMENTS',
  'Sign convention: Negative (-) = Purchase/Charge; Positive (+) = Payment/Refund Credit',
  '-------------------------------------------------------------------------------------TXN_ID',
  '',
  'TXN_DATE',
  '',
  'DESCRIPTION',
  '',
  'AMOUNT',
  '',
  '-------------------------------------------------------------------------------------VIS-0162',
  '',
  '2025-10-20',
  '',
  'HOME DEPOT PRO #4012 BEND',
  '',
  '-130.49',
  '',
  'VIS-0165',
  '',
  '2025-10-24',
  '',
  'AUTOPAY PAYMENT - THANK YOU',
  '',
  '3808.00',
].join('\n');

const CHASE_INK = [
  'CHASE INK BUSINESS *5290 - STATEMENT PERIOD: 2025-10-19 THROUGH 2025-11-18',
  'Previous Balance: $4,879.57',
  'Payments: -$4,879.57',
  'New Charges: $4,650.51',
  'Ending Balance: $4,650.51',
  '--------------------------------------------------------------------------------------TXN_ID',
  'TXN_DATE',
  'DESCRIPTION',
  'AMOUNT',
  '--------------------------------------------------------------------------------------CIPAY-202511 2025-11-14 PAYMENT THANK YOU - AUTOPAY',
  '-4879.57',
  'CI25-0135',
  '2025-10-20 FASTENAL COMPANY TXAUS',
  '456.84',
  'CI25-0143',
  '2025-11-06 AIRGAS REFRIGERANT SUPPLY',
  '417.26',
  'CI25-0144',
  '2025-11-06 AIRGAS REFRIGERANT SUPPLY',
  '417.26',
].join('\n');

describe('PLUG Case 04 brokerage crypto and 1099 CSV feeds', () => {
  it('reads Coinbase and Kraken net_usd_cash_change as signed cash cents', () => {
    const coinbase = parseBankCsv(Buffer.from(COINBASE));
    assert.equal(coinbase.label, 'Generic crypto CSV');
    assert.equal(coinbase.rows.length, 2);
    assert.equal(coinbase.rows[0]?.amountCents, -45125n);
    assert.equal(coinbase.rows[0]?.externalId, 'CB-1001');
    assert.match(coinbase.rows[0]?.description ?? '', /synthetic coinbase buy/);
    assert.match(coinbase.rows[0]?.description ?? '', /txn type BUY/);
    assert.match(coinbase.rows[0]?.description ?? '', /asset BTC/);
    const kraken = parseBankCsv(Buffer.from(KRAKEN));
    assert.equal(kraken.rows[0]?.amountCents, -300200n);
    assert.equal(kraken.rows[0]?.externalId, 'KR-2001');
  });

  it('reads Fidelity net_cash_change_usd and keeps action, symbol, and notes', () => {
    const st = parseBankCsv(Buffer.from(FIDELITY));
    assert.equal(st.label, 'Generic brokerage CSV');
    assert.equal(st.rows[0]?.amountCents, -12500n);
    assert.equal(st.rows[1]?.amountCents, 5200n);
    assert.equal(st.rows[0]?.externalId, 'FD-3001');
    assert.match(st.rows[0]?.description ?? '', /synthetic fidelity buy/);
    assert.match(st.rows[0]?.description ?? '', /action BUY/);
    assert.match(st.rows[0]?.description ?? '', /symbol SYN/);
  });

  it('reads 1099-B and 1099-DA realization CSVs from date_sold and proceeds', () => {
    const b = parseBankCsv(Buffer.from(FORM_1099B));
    assert.equal(b.label, 'Generic 1099-B CSV');
    assert.equal(b.realization, true);
    assert.equal(b.rows[0]?.date, '2026-01-07');
    assert.equal(b.rows[0]?.amountCents, 5200n);
    assert.match(b.rows[0]?.externalId ?? '', /^1099-B:SB-4001\|/);
    assert.match(b.rows[0]?.description ?? '', /symbol SYN/);
    const da = parseBankCsv(Buffer.from(FORM_1099DA));
    assert.equal(da.label, 'Generic 1099-DA CSV');
    assert.equal(da.realization, true);
    assert.equal(da.rows[0]?.date, '2026-01-06');
    assert.equal(da.rows[0]?.amountCents, 18320n);
    assert.match(da.rows[0]?.externalId ?? '', /^1099-DA:SD-5001\|/);
    assert.match(da.rows[0]?.description ?? '', /digital asset BTC/);
  });

  it('sa intake proposes Coinbase and Fidelity cash and keeps 1099 lots off the cash account', () => {
    const { b, drop } = books();
    writeFileSync(join(drop, 'coinbase.csv'), COINBASE);
    writeFileSync(join(drop, 'fidelity.csv'), FIDELITY);
    writeFileSync(join(drop, '1099b.csv'), FORM_1099B);
    writeFileSync(join(drop, '1099da.csv'), FORM_1099DA);
    const items = intake(b, drop, { by: 'bot', bankAccount: '1200', offsetAccount: '9999' });
    assert.equal(items.every((item) => item.statement !== null && item.statement.rows.length > 0), true);
    assert.equal(b.proposals('open').length, 4);
    const cash = b.proposals('open').map((p) => p.entry.lines.find((l) => l.account === '1200')?.amountCents).sort();
    assert.deepEqual(cash, ['-12500', '-45125', '18320', '5200']);
    const lots = items.filter((item) => item.path.startsWith('1099'));
    assert.equal(lots.every((item) => item.proposals === null), true);
    assert.equal(lots.every((item) => /tax lot/.test(item.notes.join('\n'))), true);
  });
});

describe('PLUG Case 06 Umpqua Business Visa PDF', () => {
  it('reconstructs blank-line TXN_ID blocks and keeps the Umpqua sign convention', () => {
    assert.equal(explicitCardSignFromText(UMPQUA_MULTILINE), 'charge-negative');
    assert.equal(explicitCardSignFromText('Sign convention: Positive = Charge; Negative = Payment'), 'charge-positive');
    assert.equal(explicitCardSignFromText('no convention printed'), null);
    assert.match(reconstructCardTxnBlocks(UMPQUA_MULTILINE), /VIS-0162 2025-10-20 HOME DEPOT PRO #4012 BEND -130.49/);
    const st = parseCardStatementText(UMPQUA_MULTILINE);
    assert.equal(st.profile, 'umpqua-visa');
    assert.equal(st.errors.length, 0, JSON.stringify(st.errors));
    assert.equal(st.rows.length, 2);
    assert.equal(st.rows[0]?.issuerRef, 'VIS-0162');
    assert.equal(st.rows[0]?.amountCents, -13049n);
    assert.equal(st.rows[1]?.issuerRef, 'VIS-0165');
    assert.equal(st.rows[1]?.amountCents, 380800n);
  });

  it('sa intake posts Umpqua purchases as card credits and payments as card debits', () => {
    const { b, drop } = books();
    writeFileSync(join(drop, 'umpqua.pdf'), pdfWithLines(UMPQUA_MULTILINE.split('\n')));
    const [item] = intake(b, join(drop, 'umpqua.pdf'), { by: 'bot', bankAccount: '2100', offsetAccount: '9999' });
    assert.equal(item?.proposals?.first !== undefined, true, item?.notes.join('\n'));
    assert.equal(cardAmount(b, 'HOME DEPOT'), '-13049');
    assert.equal(cardAmount(b, 'AUTOPAY PAYMENT'), '380800');
  });
});

describe('PLUG Case 07 Chase Ink autopay and txn_id dedupe', () => {
  it('captures CIPAY autopay lines whether the amount is on the same or next line', () => {
    const nextLine = parseCardStatementText(CHASE_INK);
    assert.equal(nextLine.errors.length, 0, JSON.stringify(nextLine.errors));
    assert.equal(nextLine.rows.some((r) => r.issuerRef === 'CIPAY-202511' && r.amountCents === 487957n), true);
    const sameLine = parseCardStatementText([
      'CHASE INK BUSINESS CREDIT CARD STATEMENT',
      'STATEMENT PERIOD: 2025-10-19 THROUGH 2025-11-18',
      'CIPAY-202512 2025-12-14 PAYMENT THANK YOU - AUTOPAY -4650.51',
      'CI25-0200 2025-12-01 SYNTHETIC SUPPLY 12.00',
    ].join('\n'));
    assert.equal(sameLine.rows[0]?.issuerRef, 'CIPAY-202512');
    assert.equal(sameLine.rows[0]?.amountCents, 465051n);
    assert.equal(sameLine.rows[1]?.amountCents, -1200n);
    const generic = parseCardStatementText([
      'CHASE INK BUSINESS CREDIT CARD STATEMENTS',
      'Billing Cycle: NOV 2025 STATEMENT',
      'cc25_v11_10         2025-10-20  SYNTHETIC TOOLING FAIR LAWN            -260.19',
      'cc25_pmt_11         2025-11-13  AUTOMATIC PAYMENT - THANK YOU                 50.00',
    ].join('\n'));
    assert.equal(generic.errors.length, 0, JSON.stringify(generic.errors));
    assert.equal(generic.rows.length, 2);
    assert.equal(generic.rows[0]?.issuerRef, 'cc25_v11_10');
    assert.equal(generic.rows[0]?.amountCents, -26019n);
    assert.equal(generic.rows[1]?.amountCents, 5000n);
  });

  it('keeps distinct CI25 ids even when merchant, date, and amount match', () => {
    const st = parseCardStatementText(CHASE_INK);
    const airgas = st.rows.filter((r) => r.description.includes('AIRGAS'));
    assert.deepEqual(airgas.map((r) => r.issuerRef), ['CI25-0143', 'CI25-0144']);
    const { b, drop } = books();
    writeFileSync(join(drop, 'chase.pdf'), pdfWithLines(CHASE_INK.split('\n')));
    intake(b, join(drop, 'chase.pdf'), { by: 'bot', bankAccount: '2100', offsetAccount: '9999' });
    assert.equal(b.proposals('open').length, 4);
    assert.equal(cardAmount(b, 'AUTOPAY'), '487957');
    assert.equal(b.proposals('open').filter((p) => p.entry.memo.includes('AIRGAS')).length, 2);
  });

  it('does not collapse the same txn_id across two card accounts, and still skips a repeated id on one account', () => {
    const { b, drop } = books();
    writeFileSync(join(drop, 'a.csv'), 'date,description,amount,txn_id\n2026-01-03,AIRGAS REFRIGERANT SUPPLY,-417.26,CI25-0143\n');
    writeFileSync(join(drop, 'b.csv'), 'date,description,amount,txn_id\n2026-01-03,AIRGAS REFRIGERANT SUPPLY CARD B,-417.26,CI25-0143\n');
    intake(b, join(drop, 'a.csv'), { by: 'bot', bankAccount: '2100', offsetAccount: '9999' });
    intake(b, join(drop, 'b.csv'), { by: 'bot', bankAccount: '2110', offsetAccount: '9999' });
    assert.equal(b.proposals('open').length, 2);
    writeFileSync(join(drop, 'c.csv'), 'date,description,amount,txn_id\n2026-01-03,AIRGAS REFRIGERANT SUPPLY OVERLAP,-417.26,CI25-0143\n');
    const again = intake(b, join(drop, 'c.csv'), { by: 'bot', bankAccount: '2100', offsetAccount: '9999' });
    assert.match(again[0]?.notes.join('\n') ?? '', /already ingested/);
    assert.equal(b.proposals('open').filter((p) => p.entry.lines.some((l) => l.account === '2100')).length, 1);
  });
});

describe('non-card PDFs are never classified as credit-card statements', () => {
  const docs = [
    ['cboe_spx_1256_statement.pdf', ['CBOE SPX SECTION 1256 STATEMENT', 'FORM 6781 BROKERAGE', '2025-10-20 SYNTHETIC OPTION 100.00']],
    ['affiliate_reimbursement_schedule.pdf', ['AFFILIATE REIMBURSEMENT SCHEDULE', '2025-10-20 SYNTHETIC REIMBURSE 25.00']],
    ['ford_bill_of_sale_and_loan.pdf', ['FORD BILL OF SALE AND LOAN', 'AMORTIZATION SCHEDULE', '2025-10-20 SYNTHETIC PAYMENT 450.00']],
    ['equipment_and_loans_2025_2026.pdf', ['EQUIPMENT AND LOANS 2025 2026', '2025-10-20 SYNTHETIC DRAW 1000.00']],
    ['irs_cp261_and_2024_m2.pdf', ['IRS CP261 TAX NOTICE', '2025-10-20 SYNTHETIC NOTICE 0.00']],
    ['banner_term_loan_and_tax_notices_2026.pdf', ['BANNER TERM LOAN AND TAX NOTICES', 'IRS NOTICE', '2025-10-20 SYNTHETIC LOAN 200.00']],
  ] as const;

  it('rejects Section 1256, loan, bill-of-sale, reimbursement, and IRS notice text', () => {
    for (const [, lines] of docs) {
      assert.equal(looksLikeCardStatement(lines.join('\n')), false, lines[0]);
    }
    assert.equal(looksLikeCardStatement('UMPQUA BUSINESS VISA STATEMENT\nPrevious Balance 10.00'), true);
    assert.equal(looksLikeCardStatement('CHASE INK BUSINESS STATEMENT\nNew Balance 10.00'), true);
  });

  it('stores those folder-drop PDFs without proposing card-liability rows', () => {
    const { b, drop } = books();
    writeFileSync(join(drop, 'chase.pdf'), pdfWithLines(CHASE_INK.split('\n')));
    for (const [name, lines] of docs) writeFileSync(join(drop, name), pdfWithLines([...lines]));
    const items = intake(b, drop, { by: 'bot', bankAccount: '2100', offsetAccount: '9999' });
    const card = items.find((item) => item.path === 'chase.pdf');
    assert.equal((card?.statement?.rows.length ?? 0) > 0, true);
    for (const [name] of docs) {
      const item = items.find((row) => row.path === name);
      assert.equal(item?.proposals, null, name);
      assert.match(item?.notes.join('\n') ?? '', /text is not read from it yet/);
    }
    assert.equal(b.proposals('open').every((p) => p.entry.lines.some((l) => l.account === '2100')), true);
    assert.equal(b.proposals('open').some((p) => /OPTION|REIMBURSE|AMORTIZATION|LOAN|NOTICE|DRAW/.test(p.entry.memo)), false);
  });
});
