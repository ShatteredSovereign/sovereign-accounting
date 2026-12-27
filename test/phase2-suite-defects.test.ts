/**
 * Phase 2 Sovereign Suite regressions: recode sign-off, card-feed signs,
 * trial-balance aliases/classification, TB export, and tax-handoff identity.
 */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { main, type Io } from '../src/cli/main.ts';
import { Books } from '../src/core/index.ts';
import { exportBookkeeping, extractBooksExportDataset, verifyTaxHandoffIntegrity, type TaxHandoffContract } from '../src/export/index.ts';
import { intake } from '../src/intake/index.ts';
import { cardFeedUsesChargePositiveConvention, ledgerAmountForIntakeAccount } from '../src/intake/card-sign.ts';
import { commitMigration, parseMigrationInput } from '../src/migrations/index.ts';
import { suggestAccountClass } from '../src/migrations/sanitize.ts';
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

function tmpDir(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

const EIN = ['12', '3456789'].join('-');

describe('sa recode never posts from a non-TTY script', () => {
  it('updates the proposal account and memo without posting a journal entry', async () => {
    const dir = tmpDir('sa-p2-recode-');
    const booksPath = join(dir, 'books.sqlite');
    const csvPath = join(dir, 'bank.csv');
    writeFileSync(csvPath, 'date,description,amount\n2026-01-03,Office Depot,-42.10\n');
    try {
      assert.equal(await main(['init', '--name', 'Recode Gate Co', '--books', booksPath], captureIo().io), 0);
      assert.equal(await main(['actor', 'add', 'owner', '--kind', 'human', '--name', 'Owner', '--books', booksPath], captureIo().io), 0);
      assert.equal(await main(['account', 'add', '1000', 'Checking', '--class', 'A', '--as', 'owner', '--books', booksPath], captureIo().io), 0);
      assert.equal(await main(['account', 'add', '6200', 'Office', '--class', 'X', '--as', 'owner', '--books', booksPath], captureIo().io), 0);
      assert.equal(await main(['account', 'add', '6900', 'Uncategorized Suspense', '--class', 'X', '--as', 'owner', '--books', booksPath], captureIo().io), 0);
      assert.equal(await main(['intake', csvPath, '--as', 'owner', '--bank-account', '1000', '--offset-account', '6900', '--books', booksPath], captureIo().io), 0);

      const recoded = captureIo();
      assert.equal(await main(['recode', '1', '--account', '6200', '--as', 'owner', '--books', booksPath], recoded.io), 0);
      assert.match(recoded.out.join('\n'), /proposed/);
      assert.doesNotMatch(recoded.out.join('\n'), /posted je:/);

      const books = Books.open(booksPath);
      try {
        assert.equal(books.proposals('posted').length, 0, 'non-TTY recode must not post a journal entry');
        const open = books.proposals('open');
        assert.equal(open.length, 1);
        const replacement = open[0];
        assert.ok(replacement);
        assert.equal(replacement.entry.lines.some((l) => l.account === '6200'), true);
        assert.equal(replacement.entry.lines.some((l) => (l.memo ?? '').includes('uncategorised')), false);
        assert.equal(replacement.entry.memo.includes('uncategorised'), false);
        assert.equal(books.trialBalance().rows.length, 0);
      } finally {
        books.close();
      }

      const sign = captureIo();
      assert.equal(await main([
        'sign', 'proposal:2', '--as', 'owner', '--role', 'approver', '--statement', 'checked', '--books', booksPath,
      ], sign.io), 1);
      assert.match(sign.err.join('\n'), /terminal/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('credit-card feed signs', () => {
  it('treats a positive generic charge as a card credit and a negative refund as a card debit', () => {
    assert.equal(cardFeedUsesChargePositiveConvention([{ amountCents: 4210n }, { amountCents: 1000n }, { amountCents: -500n }]), true);
    assert.equal(ledgerAmountForIntakeAccount(4210n, 'L', 'generic'), -4210n);
    assert.equal(ledgerAmountForIntakeAccount(-1000n, 'L', 'generic'), 1000n);
    assert.equal(ledgerAmountForIntakeAccount(-2999n, 'L', 'chase-card'), -2999n);
    assert.equal(ledgerAmountForIntakeAccount(-2999n, 'L', 'ofx'), -2999n);
    assert.equal(ledgerAmountForIntakeAccount(4210n, 'A', 'generic'), 4210n);
  });

  it('posts card charges and payments in the liability direction after human approval', () => {
    const dir = tmpDir('sa-p2-card-');
    const booksPath = join(dir, 'books.sqlite');
    const csvPath = join(dir, 'card-feed.csv');
    writeFileSync(csvPath, [
      'date,description,amount',
      '2026-01-03,SYNTHETIC OFFICE CHARGE,42.10',
      '2026-01-08,SYNTHETIC CARD REFUND,-10.00',
      '2026-01-10,SYNTHETIC AUTOPAY PAYMENT,-32.10',
    ].join('\n'));
    const books = Books.create(booksPath, { name: 'Card Feed Co (SYNTHETIC)' });
    try {
      books.addActor({ handle: 'owner', kind: 'human', displayName: 'Owner' });
      books.addActor({ handle: 'bot', kind: 'agent', displayName: 'Intake' });
      books.addAccount({ number: '2100', name: 'Business Credit Card', class: 'L' }, 'owner');
      books.addAccount({ number: '6100', name: 'Office', class: 'X' }, 'owner');
      books.addAccount({ number: '1000', name: 'Checking', class: 'A' }, 'owner');
      books.addAccount({ number: '6900', name: 'Uncategorized Suspense', class: 'X' }, 'owner');
      intake(books, csvPath, { by: 'bot', bankAccount: '2100', offsetAccount: '6900' });
      const [charge, refund, payment] = books.proposals('open');
      assert.ok(charge);
      assert.ok(refund);
      assert.ok(payment);
      assert.deepEqual(charge.entry.lines.map((l) => [l.account, l.amountCents]), [['2100', '-4210'], ['6900', '4210']]);
      assert.deepEqual(refund.entry.lines.map((l) => [l.account, l.amountCents]), [['2100', '1000'], ['6900', '-1000']]);
      assert.deepEqual(payment.entry.lines.map((l) => [l.account, l.amountCents]), [['2100', '3210'], ['6900', '-3210']]);

      const chargeRef = `proposal:${String(charge.id)}`;
      books.sign({ subject: chargeRef, role: 'approver', statement: 'card charge', contentHash: books.subject(chargeRef).contentHash }, 'owner');
      books.post(charge.id, 'owner');
      const afterCharge = books.trialBalance().rows.find((r) => r.account === '2100');
      assert.equal(afterCharge?.creditCents, 4210n);
      assert.equal(afterCharge?.debitCents, 0n);
      for (const prop of books.proposals('open')) {
        const ref = `proposal:${String(prop.id)}`;
        books.sign({ subject: ref, role: 'approver', statement: 'card refund or payment', contentHash: books.subject(ref).contentHash }, 'owner');
        books.post(prop.id, 'owner');
      }
      assert.equal(books.trialBalance().rows.find((r) => r.account === '2100'), undefined);
    } finally {
      books.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('legacy trial-balance import classification', () => {
  it('keeps QuickBooks account,name,debit,credit codes and balance-sheet classes', () => {
    const csv = [
      'account,name,debit,credit',
      '1000,Operating Checking,50000.00,0',
      '1200,Accounts Receivable,12000.00,0',
      '2000,Accounts Payable,0,18000.00',
      '3000,Common Stock,0,44000.00',
    ].join('\n');
    const parsed = parseMigrationInput('trial-balance', csv);
    assert.equal(parsed.accounts.find((a) => a.name === 'Operating Checking')?.code, '1000');
    assert.equal(parsed.accounts.find((a) => a.name === 'Accounts Receivable')?.suggestedClass, 'A');
    assert.equal(parsed.accounts.find((a) => a.name === 'Accounts Payable')?.suggestedClass, 'L');

    const dir = tmpDir('sa-p2-qbo-tb-');
    const booksPath = join(dir, 'books.sqlite');
    const books = Books.create(booksPath, { name: 'QBO Alias Co (SYNTHETIC)' });
    try {
      books.addActor({ handle: 'owner', kind: 'human', displayName: 'Owner' });
      applyCoaTemplate(books, 's-corp', 'owner');
      const report = commitMigration(books, 'trial-balance', csv, {
        booksPath, actor: 'owner', openingDate: '2026-01-01', preservePl: true,
      });
      assert.equal(report.trialBalanceVerified, true);
      const byNumber = new Map(books.accounts().map((a) => [a.number, a]));
      assert.equal(byNumber.get('1000')?.name, 'Operating Checking');
      assert.equal(byNumber.get('1200')?.class, 'A');
      assert.equal(byNumber.get('2000')?.class, 'L');
      assert.equal(books.trialBalance({ asOf: '2026-01-01' }).rows.find((r) => r.account === '1000')?.debitCents, 5_000_000n);
    } finally {
      books.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('classifies Xero Prepayment as asset and Sales Tax as liability', () => {
    assert.equal(suggestAccountClass('Prepayment', 'Prepaid Insurance'), 'A');
    assert.equal(suggestAccountClass('Sales Tax', 'Sales Tax'), 'L');
    const csv = [
      'Account Code,Account,Type,Debit,Credit',
      '1000,Bank,Bank,2000.00,0',
      '1300,Prepaid Insurance,Prepayment,600.00,0',
      '2200,Sales Tax,Sales Tax,0,400.00',
      '3000,Equity,Equity,0,2200.00',
    ].join('\n');
    const parsed = parseMigrationInput('xero-csv', csv);
    assert.equal(parsed.accounts.find((a) => a.name === 'Prepaid Insurance')?.suggestedClass, 'A');
    assert.equal(parsed.accounts.find((a) => a.name === 'Sales Tax')?.suggestedClass, 'L');
  });

  it('classifies codeless Excel Prepaid Insurance as asset and Bank Fees as expense', () => {
    assert.equal(suggestAccountClass('', 'Prepaid Insurance'), 'A');
    assert.equal(suggestAccountClass('', 'Bank Fees'), 'X');
    assert.equal(suggestAccountClass('', 'Bank Charges'), 'X');
    assert.equal(suggestAccountClass('', 'Bank Service Charges'), 'X');
    assert.equal(suggestAccountClass('', 'Merchant Fees'), 'X');
    const csv = [
      'name,debit,credit',
      'Prepaid Insurance,500.00,0',
      'Bank Fees,50.00,0',
      'Owner Equity,0,550.00',
    ].join('\n');
    const parsed = parseMigrationInput('trial-balance', csv);
    assert.equal(parsed.accounts.find((a) => a.name === 'Prepaid Insurance')?.suggestedClass, 'A');
    assert.equal(parsed.accounts.find((a) => a.name === 'Bank Fees')?.suggestedClass, 'X');
    assert.notEqual(parsed.accounts.find((a) => a.name === 'Bank Fees')?.suggestedClass, 'A');
  });
});

describe('trial balance export to xero-csv and qbd-iif', () => {
  it('writes valid TB files for both formats', async () => {
    const dir = tmpDir('sa-p2-tb-export-');
    const booksPath = join(dir, 'books.sqlite');
    const srcPath = join(dir, 'note.txt');
    writeFileSync(srcPath, 'synthetic opening support\n');
    const books = Books.create(booksPath, { name: 'TB Export Co (SYNTHETIC)' });
    try {
      books.addActor({ handle: 'owner', kind: 'human', displayName: 'Owner' });
      books.addAccount({ number: '1000', name: 'Cash', class: 'A' }, 'owner');
      books.addAccount({ number: '3000', name: 'Equity', class: 'E' }, 'owner');
      const src = books.addSource({ path: srcPath, provenance: 'firm' }, 'owner');
      const prop = books.propose({
        date: '2026-01-01',
        memo: 'Opening cash',
        kind: 'opening',
        lines: [
          { account: '1000', amountCents: 10_000n },
          { account: '3000', amountCents: -10_000n },
        ],
        cites: [{ source: src.displayNo, line: 1 }],
      }, 'owner');
      books.sign({
        subject: `proposal:${String(prop.id)}`,
        role: 'approver',
        statement: 'opening',
        contentHash: prop.contentHash,
      }, 'owner');
      books.post(prop.id, 'owner');
      const dataset = extractBooksExportDataset(books);
      const xero = exportBookkeeping({ format: 'xero-csv', type: 'tb', dataset });
      const qbd = exportBookkeeping({ format: 'qbd-iif', type: 'tb', dataset });
      assert.equal(xero.balanced, true);
      assert.match(xero.content, /\*AccountCode,\*Account,Debit,Credit/);
      assert.match(xero.content, /1000,Cash,100.00,0.00/);
      assert.equal(qbd.balanced, true);
      assert.match(qbd.content, /!TRIALBAL/);
      assert.match(qbd.content, /TRIALBAL\t1000\tCash/);
    } finally {
      books.close();
    }

    const xeroOut = join(dir, 'tb-xero.csv');
    const qbdOut = join(dir, 'tb.iif');
    assert.equal(await main(['export', '--books', booksPath, '--format', 'xero-csv', '--type', 'tb', '--out', xeroOut], captureIo().io), 0);
    assert.equal(await main(['export', '--books', booksPath, '--format', 'qbd-iif', '--type', 'tb', '--out', qbdOut], captureIo().io), 0);
    assert.match(readFileSync(xeroOut, 'utf8'), /1000,Cash/);
    assert.match(readFileSync(qbdOut, 'utf8'), /TRIALBAL/);
    rmSync(dir, { recursive: true, force: true });
  });
});

describe('tax handoff includes EIN and address', () => {
  it('copies configured ein and address onto the handoff packet', async () => {
    const root = tmpDir('sa-p2-handoff-');
    const dir = join(root, 'books');
    mkdirSync(dir);
    const booksPath = join(dir, 'books.sqlite');
    const books = Books.create(booksPath, { name: 'Handoff Identity Co (SYNTHETIC)' });
    books.addActor({ handle: 'owner', kind: 'human', displayName: 'Owner' });
    applyCoaTemplate(books, 's-corp', 'owner');
    books.close();
    const profile = {
      schemaVersion: 'sovereign.entity-profile.v1',
      entityId: 'ent-handoff',
      legalName: 'Handoff Identity LLC',
      entityType: 's_corp',
      taxIds: { ein: EIN },
      accountingMethod: 'accrual',
      fiscalYearEnd: '12-31',
      address: { line1: '100 Example St', city: 'Lake Charles', state: 'LA', postalCode: '70607', country: 'US' },
      updatedAt: '2026-12-01T00:00:00.000Z',
    };
    writeFileSync(join(dir, 'entity-profile.json'), JSON.stringify(profile, null, 2));
    const outPath = join(dir, 'tax-handoff.json');
    try {
      assert.equal(await main(['tax-handoff', '--books', booksPath, '--tax-year', '2026', '--out', outPath], captureIo().io), 0);
      const handoff = JSON.parse(readFileSync(outPath, 'utf8')) as TaxHandoffContract;
      assert.equal(handoff.ein, EIN);
      assert.equal(handoff.taxIds?.ein, EIN);
      assert.deepEqual(handoff.address, profile.address);
      assert.equal(verifyTaxHandoffIntegrity(handoff), true);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
