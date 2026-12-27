import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { main, type Io } from '../src/cli/main.ts';
import { Books, buildBalanceSheet, buildIncomeStatement } from '../src/core/index.ts';
import { normalizeCsvHeader } from '../src/core/csv.ts';
import { parseBankCsv } from '../src/intake/index.ts';
import { commitMigration, parseMigrationInput } from '../src/migrations/index.ts';
import { isSuspenseAccount, listSuspenseItems } from '../src/recode/index.ts';
import { applyCoaTemplate } from '../src/templates/index.ts';

function captureIo(): { io: Io; out: string[]; err: string[] } {
  const out: string[] = [];
  const err: string[] = [];
  return {
    out,
    err,
    io: { out: (s) => out.push(s), err: (s) => err.push(s), interactive: false, prompt: () => Promise.resolve('') },
  };
}

const UNDERSCORE_TB = [
  'account_code,account_name,debit,credit',
  '1000,Cash,50000.00,0',
  '1200,Accounts Receivable,12000.00,0',
  '1500,Equipment,186400.00,0',
  '1510,Accumulated Depreciation,0,42000.00',
  '2000,Accounts Payable,0,18000.00',
  '3000,Common Stock,0,110000.00',
  '3100,Retained Earnings,0,25000.00',
  '4000,Revenue,0,210000.00',
  '5000,COGS,80000.00,0',
  '6100,Wages,39400.00,0',
  '6200,Payroll Tax Expense,27100.00,0',
  '6300,Rent,10100.00,0',
].join('\n');

const SHOP_TB = [
  'code,name,debit,credit',
  '1000,Cash,40000.00,0',
  '3000,Common Stock,0,30000.00',
  '3100,Retained Earnings,0,5000.00',
  '6900,Shop Supplies,5000.00,0',
  '4000,Revenue,0,20000.00',
  '6100,Wages,10000.00,0',
].join('\n');

function openBooks(prefix: string, template: boolean): { dir: string; booksPath: string; books: Books } {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  const booksPath = join(dir, 'books.sqlite');
  const books = Books.create(booksPath, { name: 'Wave 2 Buyer (SYNTHETIC)' });
  books.addActor({ handle: 'tyler', kind: 'human', displayName: 'Tyler' });
  if (template) applyCoaTemplate(books, 's-corp', 'tyler');
  return { dir, booksPath, books };
}

describe('CSV header normalization', () => {
  it('trims, lowercases, and turns underscores and hyphens into single spaces', () => {
    assert.equal(normalizeCsvHeader('  Account_Code  '), 'account code');
    assert.equal(normalizeCsvHeader('account-name'), 'account name');
    assert.equal(normalizeCsvHeader('ACCT__CODE'), 'acct code');
    assert.equal(normalizeCsvHeader('*Account Number'), 'account number');
    assert.equal(normalizeCsvHeader('\uFEFFDebit'), 'debit');
  });
});

describe('P1 trial-balance CSV headers and empty-import refusal', () => {
  it('imports account_code,account_name,debit,credit, keeps names, and closes PY P&L to retained earnings', () => {
    const { dir, booksPath, books } = openBooks('sa-w2-uscore-', true);
    try {
      const parsed = parseMigrationInput('trial-balance', UNDERSCORE_TB);
      assert.equal(parsed.accounts.length, 12);
      assert.equal(parsed.accounts.some((a) => a.code === '1200' && a.name === 'Accounts Receivable'), true);
      const report = commitMigration(books, 'trial-balance', UNDERSCORE_TB, { booksPath, actor: 'tyler', openingDate: '2026-01-01' });
      assert.equal(report.accountsCreated > 0, true);
      assert.equal(report.importedCount, 1);
      assert.equal(report.trialBalanceVerified, true);
      const byNumber = new Map(books.accounts().map((a) => [a.number, a]));
      assert.equal(byNumber.get('1200')?.name, 'Accounts Receivable');
      assert.equal(byNumber.get('6100')?.name, 'Wages');
      const tb = books.trialBalance({ asOf: '2026-01-01' });
      const bs = buildBalanceSheet(tb);
      const pnl = buildIncomeStatement(tb);
      assert.equal(bs.balanced, true);
      assert.equal(tb.rows.find((r) => r.account === '3100')?.creditCents, 7_840_000n);
      assert.equal(pnl.totalRevenueCents, 0n);
      assert.equal(pnl.totalExpenseCents, 0n);
      assert.equal(pnl.netIncomeCents, 0n);
      assert.equal(books.verify().ok, true);
    } finally {
      books.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('accepts hyphen and acct_* header aliases', () => {
    const hyphen = 'account-code,account-name,debit,credit\n1000,Cash,100.00,0\n3000,Equity,0,100.00\n';
    const acct = 'acct_code,acct_name,debit,credit,balance\n1000,Cash,50.00,0,50.00\n3000,Equity,0,50.00,50.00\n';
    assert.equal(parseMigrationInput('trial-balance', hyphen).accounts.length, 2);
    assert.equal(parseMigrationInput('trial-balance', acct).accounts[0]?.name, 'Cash');
  });

  it('refuses an unrecognized-header trial balance instead of reporting a verified empty import', () => {
    const bad = 'foo,bar,debit,credit\n1000,Cash,100.00,0\n3000,Equity,0,100.00\n';
    assert.throws(() => parseMigrationInput('trial-balance', bad), /imported 0 accounts.*Detected headers: foo, bar, debit, credit.*Expected columns/s);
    const { dir, booksPath, books } = openBooks('sa-w2-empty-', false);
    try {
      assert.throws(
        () => commitMigration(books, 'trial-balance', bad, { booksPath, actor: 'tyler' }),
        /imported 0 accounts/,
      );
      assert.equal(books.accounts().length, 0);
    } finally {
      books.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('CLI migrate import exits non-zero on unrecognized headers and never prints verified: true', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'sa-w2-cli-'));
    const booksPath = join(dir, 'books.sqlite');
    const tbPath = join(dir, 'prior-year-tb-2025.csv');
    writeFileSync(tbPath, 'foo,bar,debit,credit\n1000,Cash,100.00,0\n3000,Equity,0,100.00\n');
    try {
      assert.equal(await main(['init', '--name', 'Header Fail Co', '--books', booksPath], captureIo().io), 0);
      assert.equal(await main(['actor', 'add', 'tyler', '--kind', 'human', '--name', 'Tyler', '--books', booksPath], captureIo().io), 0);
      const imported = captureIo();
      const code = await main(['migrate', 'import', tbPath, '--source', 'trial-balance', '--as', 'tyler', '--books', booksPath], imported.io);
      assert.equal(code, 1);
      const text = imported.out.join('\n') + imported.err.join('\n');
      assert.match(text, /imported 0 accounts/);
      assert.match(text, /Detected headers: foo, bar, debit, credit/);
      assert.equal(text.includes('trial balance verified: true'), false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('CLI migrate import accepts underscore headers from a prior-year CSV', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'sa-w2-cli-ok-'));
    const booksPath = join(dir, 'books.sqlite');
    const tbPath = join(dir, 'prior-year-tb-2025.csv');
    writeFileSync(tbPath, UNDERSCORE_TB);
    try {
      assert.equal(await main(['init', '--name', 'Header Ok Co', '--books', booksPath], captureIo().io), 0);
      assert.equal(await main(['actor', 'add', 'tyler', '--kind', 'human', '--name', 'Tyler', '--books', booksPath], captureIo().io), 0);
      const imported = captureIo();
      assert.equal(await main(['migrate', 'import', tbPath, '--source', 'trial-balance', '--as', 'tyler', '--books', booksPath], imported.io), 0);
      assert.match(imported.out.join('\n'), /trial balance verified: true/);
      const books = Books.open(booksPath);
      try {
        assert.equal(books.accounts().some((a) => a.number === '1200' && a.name === 'Accounts Receivable'), true);
        assert.equal(buildIncomeStatement(books.trialBalance({ asOf: '2026-01-01' })).netIncomeCents, 0n);
      } finally {
        books.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('bank CSV headers accept underscores', () => {
  it('reads transaction_date and transaction_description as the generic date and description columns', () => {
    const st = parseBankCsv(Buffer.from('transaction_date,transaction_description,amount\n2026-01-03,Office Depot,-12.00\n', 'utf8'));
    assert.equal(st.rows.length, 1);
    assert.equal(st.rows[0]?.date, '2026-01-03');
    assert.equal(st.rows[0]?.description, 'Office Depot');
  });
});

describe('P2 imported 6900 Shop Supplies is not suspense', () => {
  it('does not list posted 6900 Shop Supplies as uncategorized suspense and keeps a dedicated 9999 holding account', () => {
    const { dir, booksPath, books } = openBooks('sa-w2-6900-', true);
    try {
      commitMigration(books, 'trial-balance', SHOP_TB, {
        booksPath, actor: 'tyler', openingDate: '2026-01-01', preservePl: true,
      });
      const shop = books.accounts().find((a) => a.number === '6900');
      assert.equal(shop?.name, 'Shop Supplies');
      assert.equal(shop === undefined ? true : isSuspenseAccount(shop), false);
      assert.equal(books.accounts().some((a) => a.number === '9999' && a.name === 'Uncategorized Suspense'), true);
      assert.equal(isSuspenseAccount({ number: '6900', name: 'Uncategorized Suspense' }), true);
      assert.equal(isSuspenseAccount({ number: '9999', name: 'Suspense' }), true);

      const srcPath = join(dir, 'note.txt');
      writeFileSync(srcPath, 'shop supplies receipt\n');
      const src = books.addSource({ path: srcPath }, 'tyler');
      const prop = books.propose({
        date: '2026-02-01', memo: 'Shop supplies',
        lines: [{ account: '6900', amountCents: 2500n }, { account: '1000', amountCents: -2500n }],
        cites: [{ source: src.displayNo, quote: 'shop supplies receipt' }],
      }, 'tyler');
      const subj = books.subject(`proposal:${String(prop.id)}`);
      books.sign({ subject: subj.ref, role: 'approver', statement: 'Approved shop supplies', contentHash: subj.contentHash }, 'tyler');
      books.post(prop.id, 'tyler');

      const listed = listSuspenseItems(books);
      assert.equal(listed.some((item) => item.suspenseAccounts.includes('6900')), false);
      assert.equal(listed.some((item) => item.memo === 'Shop supplies'), false);
    } finally {
      books.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('CLI recode list ignores real 6900 Shop Supplies activity', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'sa-w2-recode-cli-'));
    const booksPath = join(dir, 'books.sqlite');
    const tbPath = join(dir, 'shop-tb.csv');
    writeFileSync(tbPath, SHOP_TB);
    try {
      assert.equal(await main(['init', '--name', 'Shop Co', '--books', booksPath], captureIo().io), 0);
      assert.equal(await main(['actor', 'add', 'tyler', '--kind', 'human', '--name', 'Tyler', '--books', booksPath], captureIo().io), 0);
      assert.equal(await main(['migrate', 'import', tbPath, '--source', 'trial-balance', '--preserve-pl', '--as', 'tyler', '--books', booksPath], captureIo().io), 0);
      const listed = captureIo();
      assert.equal(await main(['recode', 'list', '--books', booksPath, '--json'], listed.io), 0);
      const items = JSON.parse(listed.out.join('')) as { suspenseAccounts: string[] }[];
      assert.equal(items.some((item) => item.suspenseAccounts.includes('6900')), false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
