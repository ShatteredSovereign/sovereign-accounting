// Generates the synthetic statements in data/. Deterministic: the same seed gives the same files.
// Everything here is invented. "Pelican Demo Fabrication LLC (SYNTHETIC)" is not a real business,
// and no real person, account number or tax identifier is used anywhere.
//
//   node examples/synthetic-small-business/generate-data.mjs [output folder, default ./data]
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const data = process.argv[2] ?? join(here, 'data');
mkdirSync(join(data, 'statements'), { recursive: true });
mkdirSync(join(data, 'notes'), { recursive: true });

function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const next = rng(20261221);
// Whole cents from an integer range, so no float arithmetic touches an amount.
const between = (lowDollars, highDollars) => BigInt(lowDollars * 100 + Math.floor(next() * (highDollars - lowDollars) * 100));
const money = (c) => (c < 0n ? '-' : '') + String((c < 0n ? -c : c) / 100n) + '.' + String((c < 0n ? -c : c) % 100n).padStart(2, '0');
const mdy = (m, d) => String(m).padStart(2, '0') + '/' + String(d).padStart(2, '0') + '/2026';

const OPENING_CHECKING = 1_842_000n; // $18,420.00 on 2026-01-01

// ---- business card (purchases are negative, payments and returns positive) -------------------------
const card = []; // { m, d, desc, cat, type, cents }
for (let m = 1; m <= 3; m++) {
  for (const d of [3, 11, 19, 27]) card.push({ m, d, desc: 'SAMPLE FUEL STOP #7', cat: 'Gas', type: 'Sale', cents: -between(55, 140) });
  card.push({ m, d: 6, desc: 'SAMPLE CAD SOFTWARE SUBSCRIPTION', cat: 'Professional Services', type: 'Sale', cents: -8_900n });
  card.push({ m, d: 9, desc: 'EXAMPLE TOOL OUTLET', cat: 'Shopping', type: 'Sale', cents: -between(90, 480) });
  card.push({ m, d: 16, desc: 'PLACEHOLDER WELDING GAS AND GEAR', cat: 'Shopping', type: 'Sale', cents: -between(140, 360) });
  card.push({ m, d: 21, desc: 'EXAMPLE DINER LUNCH MEETING', cat: 'Food & Drink', type: 'Sale', cents: -between(28, 74) });
}
// Two identical fuel purchases on one day. Both are real; intake flags them for a person to look at.
card.push({ m: 2, d: 14, desc: 'SAMPLE FUEL STOP #7', cat: 'Gas', type: 'Sale', cents: -7_218n });
card.push({ m: 2, d: 14, desc: 'SAMPLE FUEL STOP #7', cat: 'Gas', type: 'Sale', cents: -7_218n });
card.push({ m: 3, d: 12, desc: 'EXAMPLE TOOL OUTLET RETURN', cat: 'Shopping', type: 'Return', cents: 6_450n });

const monthTotal = (m) => -card.filter((r) => r.m === m && r.type !== 'Payment').reduce((s, r) => s + r.cents, 0n);
// The card is paid off on the 5th of the next month, from checking.
const payments = [{ m: 2, d: 5, cents: monthTotal(1) }, { m: 3, d: 5, cents: monthTotal(2) }];
for (const p of payments) card.push({ m: p.m, d: p.d, desc: 'PAYMENT THANK YOU - SYNTHETIC', cat: '', type: 'Payment', cents: p.cents });

// ---- checking ----------------------------------------------------------------------------------------
const chk = []; // { m, d, desc, type, cents }
for (let m = 1; m <= 3; m++) {
  chk.push({ m, d: 1, desc: 'ACH EXAMPLE INDUSTRIAL PARK LLC SHOP RENT', type: 'ACH_DEBIT', cents: -165_000n });
  chk.push({ m, d: 2, desc: 'ACH SAMPLE SHOP INSURANCE CO PREMIUM', type: 'ACH_DEBIT', cents: -31_240n });
  chk.push({ m, d: 4, desc: 'ACH PLACEHOLDER STEEL SUPPLY', type: 'ACH_DEBIT', cents: -between(1200, 3800) });
  chk.push({ m, d: 17, desc: 'ACH PLACEHOLDER STEEL SUPPLY', type: 'ACH_DEBIT', cents: -between(900, 3200) });
  chk.push({ m, d: 8, desc: 'ACH SAMPLE POWER AND LIGHT', type: 'ACH_DEBIT', cents: -between(380, 520) });
  chk.push({ m, d: 10, desc: 'ACH EXAMPLE EQUIPMENT FINANCE LOAN PMT', type: 'ACH_DEBIT', cents: -45_000n });
  chk.push({ m, d: 15, desc: 'ONLINE TRANSFER TO OWNER PERSONAL (SYNTHETIC)', type: 'ACCT_XFER', cents: -200_000n });
  chk.push({ m, d: 28, desc: 'MONTHLY SERVICE FEE', type: 'FEE_TRANSACTION', cents: -1_500n });
  const customers = ['SAMPLE CUSTOMER A LLC', 'DEMO CUSTOMER B INC', 'PLACEHOLDER CUSTOMER C CO', 'EXAMPLE CUSTOMER D LLC'];
  const deposits = 4 + (m % 2);
  for (let i = 0; i < deposits; i++) {
    chk.push({ m, d: 6 + i * 5, desc: 'ACH DEPOSIT ' + customers[i % customers.length] + ' INV ' + (2600 + m * 10 + i), type: 'ACH_CREDIT', cents: between(2400, 9400) });
  }
}
chk.push({ m: 2, d: 12, desc: 'ACH DEMO WELDER SALES MIG 250 WELDER', type: 'ACH_DEBIT', cents: -420_000n });
for (const p of payments) chk.push({ m: p.m, d: p.d, desc: 'ONLINE PAYMENT TO BUSINESS CARD', type: 'ACCT_XFER', cents: -p.cents });

// Chronological order first (so the running balance is exact), then newest-first like a real export.
chk.forEach((r, i) => { r.i = i; });
chk.sort((a, b) => a.m - b.m || a.d - b.d || a.i - b.i);
let balance = OPENING_CHECKING;
for (const r of chk) { balance += r.cents; r.balance = balance; }
const rows = ['Details,Posting Date,Description,Amount,Type,Balance,Check or Slip #'];
for (const r of [...chk].reverse()) {
  rows.push([r.cents < 0n ? 'DEBIT' : 'CREDIT', mdy(r.m, r.d), '"' + r.desc + '"', money(r.cents), r.type, money(r.balance), ','].join(','));
}
writeFileSync(join(data, 'statements', 'checking-2026-q1.csv'), rows.join('\n') + '\n');

card.forEach((r, i) => { r.i = i; });
card.sort((a, b) => a.m - b.m || a.d - b.d || a.i - b.i);
const crows = ['Transaction Date,Post Date,Description,Category,Type,Amount,Memo'];
for (const r of card) crows.push([mdy(r.m, r.d), mdy(r.m, r.d), '"' + r.desc + '"', r.cat, r.type, money(r.cents), ''].join(','));
writeFileSync(join(data, 'statements', 'card-2026-q1.csv'), crows.join('\n') + '\n');

writeFileSync(join(data, 'notes', 'opening-balances.txt'), [
  'Pelican Demo Fabrication LLC (SYNTHETIC) - opening balances at 2026-01-01',
  'Operating checking (ending 0000): 18420.00',
  'Shop equipment, at cost: 9500.00',
  'Equipment loan, principal outstanding: 6000.00',
  'Owner equity (balancing figure): 21920.00',
  'All names and figures in this file are invented.',
  '',
].join('\n'));
writeFileSync(join(data, 'notes', 'loan-notice.txt'), [
  'Example Equipment Finance (SYNTHETIC) - loan payment notice',
  'Monthly payment 450.00 is split as interest 35.00 and principal 415.00.',
  'The split is fixed for this demo. A real lender sends a new split each month.',
  '',
].join('\n'));
writeFileSync(join(data, 'chart-of-accounts.csv'), [
  'number,name,class',
  '1000,Operating checking (ending 0000),A',
  '1500,Shop equipment,A',
  '2100,Business credit card,L',
  '2500,Equipment loan,L',
  '3000,Owner equity,E',
  '3100,Owner draws,E',
  '4000,Fabrication sales,R',
  '5000,Materials (steel and consumables),X',
  '6100,Shop rent,X',
  '6200,Utilities,X',
  '6300,Software subscriptions,X',
  '6400,Tools and supplies,X',
  '6500,Bank fees,X',
  '6600,Insurance,X',
  '6700,Loan interest,X',
  '6800,Fuel and vehicle,X',
  '6900,Meals,X',
  '',
].join('\n'));
// A row is booked to the first rule whose text appears in its description. Order matters.
writeFileSync(join(data, 'categories.csv'), [
  'match,account',
  'ACH DEPOSIT,4000',
  'STEEL SUPPLY,5000',
  'WELDING GAS,5000',
  'TOOL OUTLET,6400',
  'SHOP RENT,6100',
  'POWER AND LIGHT,6200',
  'SOFTWARE,6300',
  'SERVICE FEE,6500',
  'INSURANCE,6600',
  'FUEL,6800',
  'DINER,6900',
  'TRANSFER TO OWNER,3100',
  'WELDER SALES,1500',
  'LOAN PMT,2500',
  'PAYMENT TO BUSINESS CARD,2100',
  '',
].join('\n'));
console.log('wrote ' + chk.length + ' checking rows, ' + card.length + ' card rows; closing checking balance ' + money(balance));
