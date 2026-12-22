// End-to-end demo on 100% synthetic data: one quarter for "Pelican Demo Fabrication LLC (SYNTHETIC)".
// It drives the real sa command line. Nothing here is mocked, and every number it prints comes from the books it builds.
//
//   npm run build
//   node examples/synthetic-small-business/run.mjs [folder] [--force]
//
// Needs Node 24+ and Python 3 (only for the pseudo-terminal that stands in for a person signing).
// SA_BIN overrides the command (default: node dist/cli/bin.js).
import { spawnSync } from 'node:child_process';
import { chmodSync, cpSync, existsSync, readdirSync, readFileSync, rmSync, writeFileSync, appendFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '..', '..');
const data = join(here, 'data');
const args = process.argv.slice(2);
const force = args.includes('--force');
const folderArg = args.find((a) => !a.startsWith('--'));
const out = resolve(folderArg ?? join(tmpdir(), 'sa-synthetic-small-business'));
const books = join(out, 'books.sqlite');
const SA = (process.env.SA_BIN ?? 'node ' + join(root, 'dist', 'cli', 'bin.js')).split(' ');
if (!process.env.SA_BIN && !existsSync(join(root, 'dist', 'cli', 'bin.js'))) {
  console.error('dist/ is missing. Run "npm run build" first.');
  process.exit(2);
}
if (existsSync(out) && readdirSync(out).length > 0) {
  if (!force) { console.error(out + ' is not empty. Pass --force to replace it.'); process.exit(2); }
  rmSync(out, { recursive: true, force: true });
}

const money = (c) => (c < 0n ? '-' : '') + (c < 0n ? -c : c) / 100n + '.' + String((c < 0n ? -c : c) % 100n).padStart(2, '0');
const cents = (s) => { const m = /^(-?)(\d+)\.(\d{2})$/.exec(s.trim()); if (!m) throw new Error('bad amount ' + s); return (m[1] ? -1n : 1n) * (BigInt(m[2]) * 100n + BigInt(m[3])); };
const fmt = (c) => (c < 0n ? '-' : '') + ((c < 0n ? -c : c) / 100n).toLocaleString('en-US') + '.' + String((c < 0n ? -c : c) % 100n).padStart(2, '0');
const pad = (s, n, right = false) => (right ? String(s).padStart(n) : String(s).padEnd(n));

function banner(text) { console.log('\n=== ' + text + ' ==='); }
/** Run sa. Prints the command and its output. expect: exit code that counts as success. */
function sa(argv, { expect = 0, quiet = false, tty = null, shown = null } = {}) {
  const full = [...argv, '--books', books];
  const cmd = tty === null ? [...SA, ...full] : ['python3', join(here, 'sign-in-terminal.py'), tty, '--', ...SA, ...full];
  const r = spawnSync(cmd[0], cmd.slice(1), { cwd: out, encoding: 'utf8', timeout: 90_000 });
  const text = (r.stdout + r.stderr).replace(/\s+$/, '');
  if (!quiet) { console.log('$ sa ' + (shown ?? argv.join(' '))); if (text) console.log(text); }
  if (r.status !== expect) { console.error('sa ' + argv.join(' ') + ' exited ' + r.status + ', expected ' + expect + '\n' + text); process.exit(1); }
  return { code: r.status, text, json: () => JSON.parse(r.stdout) };
}
const saJson = (argv) => sa([...argv, '--json'], { quiet: true }).json();

function parseCsv(text) {
  return text.trim().split('\n').map((line) => {
    const cells = []; let cur = ''; let q = false;
    for (const ch of line.replace(/\r$/, '')) {
      if (ch === '"') q = !q; else if (ch === ',' && !q) { cells.push(cur); cur = ''; } else cur += ch;
    }
    cells.push(cur);
    return cells;
  });
}

const summary = {};

// ---------------------------------------------------------------------------------------------------
banner('1. Create the books, the people and the chart of accounts');
spawnSync('mkdir', ['-p', out]);
sa(['init', '--name', 'Pelican Demo Fabrication LLC (SYNTHETIC)']);
sa(['actor', 'add', 'jordan', '--kind', 'human', '--name', 'Jordan Sample (owner, SYNTHETIC)'], { quiet: true });
sa(['actor', 'add', 'rules-bot', '--kind', 'code', '--name', 'Categorisation script (proposes only)'], { quiet: true });
console.log('$ sa actor add jordan --kind human ...   (the owner, the only one who can sign)');
console.log('$ sa actor add rules-bot --kind code ... (proposes entries, can never sign)');
const coa = parseCsv(readFileSync(join(data, 'chart-of-accounts.csv'), 'utf8')).slice(1);
for (const [number, name, cls] of coa) sa(['account', 'add', number, name, '--class', cls, '--as', 'jordan'], { quiet: true });
console.log('$ sa account add ... x ' + coa.length + '   (from data/chart-of-accounts.csv)');

// ---------------------------------------------------------------------------------------------------
banner('2. Take in the bank and card statements (stored read-only, checked, nothing proposed yet)');
sa(['intake', join(data, 'statements'), '--as', 'rules-bot'], { shown: 'intake data/statements --as rules-bot' });
sa(['source', 'add', join(data, 'notes', 'opening-balances.txt'), '--as', 'jordan', '--provenance', 'client'], { quiet: true });
sa(['source', 'add', join(data, 'notes', 'loan-notice.txt'), '--as', 'jordan', '--provenance', 'third_party'], { quiet: true });
const sources = saJson(['sources']);
const srcNo = (name) => sources.find((s) => s.originalName === name).displayNo;
const S = { chk: srcNo('checking-2026-q1.csv'), card: srcNo('card-2026-q1.csv'), open: srcNo('opening-balances.txt'), loan: srcNo('loan-notice.txt') };
console.log('$ sa sources   -> ' + Object.entries(S).map(([k, v]) => v + ' ' + k).join(', '));

// ---------------------------------------------------------------------------------------------------
banner('3. The categorisation script proposes one entry per statement row, each citing its line');
const rules = parseCsv(readFileSync(join(data, 'categories.csv'), 'utf8')).slice(1);
const ruleFor = (desc) => { const r = rules.find(([m]) => desc.toUpperCase().includes(m)); if (!r) throw new Error('no rule for ' + desc); return r[1]; };
const iso = (mdy) => { const [m, d, y] = mdy.split('/'); return y + '-' + m + '-' + d; };
const chkRows = parseCsv(readFileSync(join(data, 'statements', 'checking-2026-q1.csv'), 'utf8')).slice(1)
  .map((c, i) => ({ line: i + 2, date: iso(c[1]), desc: c[2], cents: cents(c[3]), balance: cents(c[5]) }));
const cardRows = parseCsv(readFileSync(join(data, 'statements', 'card-2026-q1.csv'), 'utf8')).slice(1)
  .map((c, i) => ({ line: i + 2, date: iso(c[0]), desc: c[2], type: c[4], cents: cents(c[5]) }));
const proposals = [];
const entry = (date, memo, lines, cites, kind) => ({ date, memo, ...(kind ? { kind } : {}), lines: lines.map(([a, side, c]) => ({ account: a, [side]: money(c) })), cites });
proposals.push(entry('2026-01-01', 'Opening balances', [['1000', 'debit', 1_842_000n], ['1500', 'debit', 950_000n], ['2500', 'credit', 600_000n], ['3000', 'credit', 2_192_000n]],
  [{ source: S.open, line: 2, quote: '18420.00' }, { source: S.open, line: 3, quote: '9500.00' }, { source: S.open, line: 4, quote: '6000.00' }, { source: S.open, line: 5, quote: '21920.00' }], 'opening'));
for (const r of [...chkRows].reverse()) {
  const acct = ruleFor(r.desc); const abs = r.cents < 0n ? -r.cents : r.cents;
  const cite = { source: S.chk, line: r.line, quote: r.desc };
  if (acct === '2500') {
    proposals.push(entry(r.date, r.desc.toLowerCase() + ' (principal and interest)', [['2500', 'debit', 41_500n], ['6700', 'debit', 3_500n], ['1000', 'credit', abs]],
      [cite, { source: S.loan, line: 2, quote: 'interest 35.00 and principal 415.00' }]));
  } else if (acct === '2100') {
    const pay = cardRows.find((c) => c.type === 'Payment' && c.date === r.date && c.cents === abs);
    if (!pay) throw new Error('no card payment row for ' + r.date);
    proposals.push(entry(r.date, r.desc.toLowerCase(), [['2100', 'debit', abs], ['1000', 'credit', abs]], [cite, { source: S.card, line: pay.line, quote: 'PAYMENT THANK YOU' }]));
  } else if (r.cents > 0n) proposals.push(entry(r.date, r.desc.toLowerCase(), [['1000', 'debit', abs], [acct, 'credit', abs]], [cite]));
  else proposals.push(entry(r.date, r.desc.toLowerCase(), [[acct, 'debit', abs], ['1000', 'credit', abs]], [cite]));
}
for (const r of cardRows) {
  if (r.type === 'Payment') continue; // booked once, from the checking row that paid it
  const acct = ruleFor(r.desc); const abs = r.cents < 0n ? -r.cents : r.cents; const cite = { source: S.card, line: r.line, quote: r.desc };
  proposals.push(r.cents < 0n ? entry(r.date, r.desc.toLowerCase(), [[acct, 'debit', abs], ['2100', 'credit', abs]], [cite])
    : entry(r.date, r.desc.toLowerCase(), [['2100', 'debit', abs], [acct, 'credit', abs]], [cite]));
}
for (const [i, p] of proposals.entries()) {
  const f = join(out, 'proposal-' + i + '.json');
  writeFileSync(f, JSON.stringify(p, null, 2));
  sa(['propose', f, '--as', 'rules-bot'], { quiet: i > 1, shown: 'propose proposal-' + i + '.json --as rules-bot' });
  rmSync(f);
  if (i === 1) console.log('... ' + (proposals.length - 2) + ' more proposals, one per remaining statement row');
}
const open = saJson(['proposals', 'list']);
console.log('\n' + open.length + ' proposals are waiting for review. Nothing is posted yet.');
summary.proposals = open.length;
summary.statementRows = chkRows.length + cardRows.length;

// ---------------------------------------------------------------------------------------------------
banner('4. What the checks refuse');
const bad = (name, body) => { const f = join(out, name); writeFileSync(f, JSON.stringify(body)); return f; };
const cite0 = { source: S.chk, line: 2, quote: chkRows[0].desc };
sa(['propose', bad('unbalanced.json', { date: '2026-03-31', memo: 'does not balance', lines: [{ account: '6400', debit: '100.00' }, { account: '1000', credit: '99.00' }], cites: [cite0] }), '--as', 'rules-bot'], { expect: 1, shown: 'propose unbalanced.json --as rules-bot' });
sa(['propose', bad('wrong-quote.json', { date: '2026-03-31', memo: 'quote is not on that line', lines: [{ account: '6400', debit: '15.00' }, { account: '1000', credit: '15.00' }], cites: [{ source: S.chk, line: 2, quote: 'AMAZON MARKETPLACE' }] }), '--as', 'rules-bot'], { expect: 1, shown: 'propose wrong-quote.json --as rules-bot' });
sa(['propose', bad('no-citation.json', { date: '2026-03-31', memo: 'cites nothing', lines: [{ account: '6400', debit: '15.00' }, { account: '1000', credit: '15.00' }], cites: [] }), '--as', 'rules-bot'], { expect: 1, shown: 'propose no-citation.json --as rules-bot' });
for (const f of ['unbalanced.json', 'wrong-quote.json', 'no-citation.json']) rmSync(join(out, f));
sa(['sign', 'proposal:1', '--as', 'rules-bot', '--role', 'approver', '--statement', 'looks fine'], { expect: 1 });
sa(['sign', 'proposal:1', '--as', 'jordan', '--role', 'approver', '--statement', 'looks fine'], { expect: 1 });
sa(['post', '1', '--as', 'jordan'], { expect: 1 });

// ---------------------------------------------------------------------------------------------------
banner('5. The owner reviews, signs and posts');
console.log('One proposal as the owner sees it (the first signature, typed in a pseudo-terminal):');
const hashOf = (n) => sa(['show', 'proposal:' + n, '--json'], { quiet: true }).json().contentHash;
const signAndPost = (n, show) => {
  const h = hashOf(n);
  sa(['sign', 'proposal:' + n, '--as', 'jordan', '--role', 'approver', '--statement', 'Checked against the cited statement line.'], { tty: h.slice(0, 8), quiet: !show });
  sa(['post', String(n), '--as', 'jordan'], { quiet: !show });
};
signAndPost(open[0].id, true);
for (const p of open.slice(1)) signAndPost(p.id, false);
console.log('... signed and posted the other ' + (open.length - 1) + ' proposals the same way');
sa(['status']);

// ---------------------------------------------------------------------------------------------------
banner('6. Reports');
sa(['tb', '--as-of', '2026-03-31']);
const tb = saJson(['tb', '--as-of', '2026-03-31']);
const bal = (n) => BigInt(tb.rows.find((r) => r.account === n)?.balanceCents ?? '0');
sa(['gl', '--account', '2100']);

banner('7. Profit and loss, balance sheet and reconciliation (computed from the tb and gl output above)');
const lines = [];
const sect = (cls) => tb.rows.filter((r) => r.class === cls);
const revenue = sect('R').reduce((s, r) => s - BigInt(r.balanceCents), 0n);
const expenses = sect('X').reduce((s, r) => s + BigInt(r.balanceCents), 0n);
const net = revenue - expenses;
lines.push('Profit and loss, 2026-01-01 to 2026-03-31', '');
for (const r of sect('R')) lines.push('  ' + pad(r.account, 6) + pad(r.name, 40) + pad(fmt(-BigInt(r.balanceCents)), 12, true));
lines.push('  ' + pad('', 6) + pad('Total revenue', 40) + pad(fmt(revenue), 12, true));
for (const r of sect('X')) lines.push('  ' + pad(r.account, 6) + pad(r.name, 40) + pad(fmt(BigInt(r.balanceCents)), 12, true));
lines.push('  ' + pad('', 6) + pad('Total expenses', 40) + pad(fmt(expenses), 12, true));
lines.push('  ' + pad('', 6) + pad('Net income', 40) + pad(fmt(net), 12, true), '');
const assets = sect('A').reduce((s, r) => s + BigInt(r.balanceCents), 0n);
const liabilities = sect('L').reduce((s, r) => s - BigInt(r.balanceCents), 0n);
const equity = sect('E').reduce((s, r) => s - BigInt(r.balanceCents), 0n);
lines.push('Balance sheet, 2026-03-31', '',
  '  ' + pad('Total assets', 46) + pad(fmt(assets), 12, true),
  '  ' + pad('Total liabilities', 46) + pad(fmt(liabilities), 12, true),
  '  ' + pad('Owner equity after draws', 46) + pad(fmt(equity), 12, true),
  '  ' + pad('Net income for the quarter', 46) + pad(fmt(net), 12, true),
  '  ' + pad('Assets minus (liabilities + equity + net income)', 46) + pad(fmt(assets - liabilities - equity - net), 12, true), '');
const openingNote = cents(/Operating checking \(ending 0000\): (\d+\.\d{2})/.exec(readFileSync(join(data, 'notes', 'opening-balances.txt'), 'utf8'))[1]);
const bankClose = chkRows[0].balance; // newest row first
const bankOpen = chkRows[chkRows.length - 1].balance - chkRows[chkRows.length - 1].cents;
const cardOwed = -cardRows.reduce((s, r) => s + r.cents, 0n);
lines.push('Reconciliation to the statements', '',
  '  ' + pad('Checking, statement closing balance', 46) + pad(fmt(bankClose), 12, true),
  '  ' + pad('Checking, ledger 1000 at 2026-03-31', 46) + pad(fmt(bal('1000')), 12, true),
  '  ' + pad('Difference', 46) + pad(fmt(bankClose - bal('1000')), 12, true),
  '  ' + pad('Checking, statement opening vs opening note', 46) + pad(fmt(bankOpen) + ' / ' + fmt(openingNote), 28, true),
  '  ' + pad('Card, statement balance owed', 46) + pad(fmt(cardOwed), 12, true),
  '  ' + pad('Card, ledger 2100 at 2026-03-31', 46) + pad(fmt(-bal('2100')), 12, true),
  '  ' + pad('Difference', 46) + pad(fmt(cardOwed + bal('2100')), 12, true));
const posted = saJson(['proposals', 'list', '--posted']);
const seen = new Map();
for (const p of posted) for (const c of p.entry.cites) if (c.source === S.chk || c.source === S.card) seen.set(c.source + ':' + c.line, (seen.get(c.source + ':' + c.line) ?? 0) + 1);
const total = chkRows.length + cardRows.length;
const once = [...seen.values()].filter((n) => n === 1).length;
lines.push('', '  ' + pad('Statement rows', 46) + pad(total, 12, true), '  ' + pad('Rows cited by exactly one posted entry', 46) + pad(once, 12, true),
  '  ' + pad('Rows never booked, or booked twice', 46) + pad(total - once, 12, true));
console.log(lines.join('\n'));
summary.revenueCents = String(revenue); summary.expensesCents = String(expenses); summary.netIncomeCents = String(net);
summary.checkingDiffCents = String(bankClose - bal('1000')); summary.cardDiffCents = String(cardOwed + bal('2100'));
summary.rowsBooked = once; summary.statementRowsTotal = total; summary.balanced = tb.balanced; summary.balanceSheetDiffCents = String(assets - liabilities - equity - net);
writeFileSync(join(out, 'report.txt'), lines.join('\n') + '\n');

// ---------------------------------------------------------------------------------------------------
banner('8. Sign off the trial balance, then verify the whole journal');
const tbHash = sa(['show', 'tb:2026-03-31', '--json'], { quiet: true }).json().contentHash;
sa(['sign', 'tb:2026-03-31', '--as', 'jordan', '--role', 'approver', '--statement', 'Trial balance agrees to both statements.'], { tty: tbHash.slice(0, 8), quiet: true });
console.log('$ sa sign tb:2026-03-31 --as jordan --role approver ...   (typed in a pseudo-terminal)');
const v = sa(['verify']);
summary.head = /head ([0-9a-f]{64})/.exec(v.text)[1];

banner('9. Tamper with a copy: change one byte of a stored statement, then verify again');
const copy = join(out, 'tampered');
cpSync(join(out, 'sources'), join(copy, 'sources'), { recursive: true });
cpSync(books, join(copy, 'books.sqlite'));
const dir = readdirSync(join(copy, 'sources'))[0];
const file = join(copy, 'sources', dir, readdirSync(join(copy, 'sources', dir))[0]);
chmodSync(file, 0o644);
appendFileSync(file, ' ');
const t = spawnSync(SA[0], [...SA.slice(1), 'verify', '--books', join(copy, 'books.sqlite')], { cwd: out, encoding: 'utf8' });
console.log('$ sa verify --books tampered/books.sqlite\n' + (t.stdout + t.stderr).replace(/\s+$/, '') + '\n(exit code ' + t.status + ')');
if (t.status !== 1) { console.error('expected verify to fail on the tampered copy'); process.exit(1); }
rmSync(copy, { recursive: true, force: true });
summary.tamperExit = t.status;
writeFileSync(join(out, 'summary.json'), JSON.stringify(summary, null, 2) + '\n');
console.log('\nDone. Books and sources are in ' + out);
