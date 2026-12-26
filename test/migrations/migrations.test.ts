import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { Books } from '../../src/core/books.ts';
import {
  commitMigration,
  normalizeImportDate,
  parseMigrationInput,
  parseMoneyCentsStrict,
  previewMigration,
  sanitizeImportText,
  suggestAccountClass,
} from '../../src/migrations/index.ts';

function setupBooks(): { dir: string; booksPath: string; books: Books } {
  const dir = mkdtempSync(join(tmpdir(), 'sa-mig-test-'));
  const booksPath = join(dir, 'books.sqlite');
  const books = Books.create(booksPath, { name: 'Migration Test Co' });
  books.addActor({ handle: 'owner', kind: 'human', displayName: 'Owner' });
  books.addAccount({ number: '1000', name: 'Operating Checking', class: 'A' }, 'owner');
  return { dir, booksPath, books };
}

describe('Zero-Re-Key Migration Importers (./migrations)', () => {
  it('parses, previews, and idempotently commits QuickBooks Desktop IIF', () => {
    const { dir, booksPath, books } = setupBooks();
    try {
      const iif = [
        '!ACCNT\tNAME\tACCNTTYPE\tACCNUM',
        'ACCNT\tOperating Checking\tBANK\t1000',
        'ACCNT\tConsulting Revenue\tINC\t4000',
        'ACCNT\tOffice Supplies\tEXP\t6200',
        '!TRNS\tTRNSID\tTRNSTYPE\tDATE\tACCNT\tNAME\tAMOUNT\tDOCNUM\tMEMO',
        '!SPL\tSPLID\tTRNSTYPE\tDATE\tACCNT\tNAME\tAMOUNT\tDOCNUM\tMEMO',
        '!ENDTRNS',
        'TRNS\t1\tDEPOSIT\t01/15/2026\tOperating Checking\tAcme\t1500.00\tDEP-1\tClient retainer',
        'SPL\t2\tDEPOSIT\t01/15/2026\tConsulting Revenue\tAcme\t-1500.00\tDEP-1\tClient retainer',
        'ENDTRNS',
        'TRNS\t3\tCHECK\t01/20/2026\tOffice Supplies\tStaples\t125.50\tCHK-1\tPaper & ink',
        'SPL\t4\tCHECK\t01/20/2026\tOperating Checking\tStaples\t-125.50\tCHK-1\tPaper & ink',
        'ENDTRNS',
      ].join('\r\n');

      const preview = previewMigration(books, 'qbo-iif', iif);
      assert.equal(preview.balanced, true);
      assert.equal(preview.transactionCount, 2);
      assert.equal(preview.mappedAccounts.length, 1);
      assert.equal(preview.unmappedAccounts.length, 2);
      assert.equal(preview.totalDebitsCents, 162_550n);

      const c1 = commitMigration(books, 'qbo-iif', iif, { booksPath, actor: 'owner' });
      assert.equal(c1.accountsCreated, 2);
      assert.equal(c1.importedCount, 2);
      assert.equal(c1.skippedDuplicateCount, 0);
      assert.equal(c1.trialBalanceVerified, true);

      // Re-importing the exact same IIF file skips all duplicates
      const c2 = commitMigration(books, 'qbo-iif', iif, { booksPath, actor: 'owner' });
      assert.equal(c2.importedCount, 0);
      assert.equal(c2.skippedDuplicateCount, 2);
      assert.equal(c2.trialBalanceVerified, true);
    } finally {
      books.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('imports QBO CSV, Xero CSV, Wave CSV, and Generic Trial Balance CSV with strict balance proof', () => {
    const { dir, booksPath, books } = setupBooks();
    try {
      const qboCoa = 'Account Number,Account Name,Account Type\n1200,Accounts Receivable,Accounts Receivable (A/R)\n2000,Accounts Payable,Accounts Payable (A/P)\n';
      const pQboCoa = previewMigration(books, 'qbo-csv', qboCoa);
      assert.equal(pQboCoa.unmappedAccounts.length, 2);
      assert.equal(pQboCoa.unmappedAccounts[0]!.suggestedClass, 'A');
      assert.equal(pQboCoa.unmappedAccounts[1]!.suggestedClass, 'L');

      const qboTb = 'Account,Type,Debit,Credit\nOperating Checking,Bank,500.00,0\nOwner Equity,Equity,0,500.00\n';
      assert.equal(previewMigration(books, 'qbo-csv', qboTb).balanced, true);

      const xeroCoa = '*Code,*Name,*Type\n200,Sales,Revenue\n400,Advertising,Expense\n';
      assert.equal(previewMigration(books, 'xero-csv', xeroCoa).unmappedAccounts.length, 2);

      const xeroTx = 'Date,Reference,Description,Account,Debit,Credit\n2026-02-01,X-1,Software subscription,Operating Checking,0,49.99\n2026-02-01,X-1,Software subscription,Software Expense,49.99,0\n';
      const cXero = commitMigration(books, 'xero-csv', xeroTx, { booksPath, actor: 'owner' });
      assert.equal(cXero.importedCount, 1);
      assert.equal(cXero.trialBalanceVerified, true);

      const waveCoa = 'Account Name,Account Type\nBank Checking,Asset\n';
      assert.equal(previewMigration(books, 'wave-csv', waveCoa).unmappedAccounts.length, 1);

      const waveTx = 'Transaction ID,Transaction Date,Account Name,Transaction Description,Amount\nW-10,02/10/2026,Operating Checking,Customer payment,250.00\nW-10,02/10/2026,Service Sales,Customer payment,-250.00\n';
      const cWave = commitMigration(books, 'wave-csv', waveTx, { booksPath, actor: 'owner' });
      assert.equal(cWave.importedCount, 1);
      assert.equal(cWave.trialBalanceVerified, true);

      const tbCsv = 'code,name,type,debit,credit\n1000,Operating Checking,asset,10000.00,0\n3000,Owner Equity,equity,0,10000.00\n';
      const cTb = commitMigration(books, 'trial-balance', tbCsv, { booksPath, actor: 'owner', openingDate: '2026-01-01' });
      assert.equal(cTb.importedCount, 1);
      assert.equal(cTb.trialBalanceVerified, true);
    } finally {
      books.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('neutralizes invisible Unicode & CSV formula injection and rejects unbalanced/malformed exports', () => {
    const f1 = sanitizeImportText(" =CMD|' /C calc'!A0");
    assert.equal(f1.modified, true);
    assert.ok(f1.value.startsWith("'="));

    const f2 = sanitizeImportText('Acme\u202E\u200B Corp');
    assert.equal(f2.modified, true);
    assert.equal(f2.value, 'Acme Corp');

    assert.equal(suggestAccountClass('', 'Retained Earnings'), 'E');
    assert.equal(suggestAccountClass('', 'Sales Income'), 'R');
    assert.equal(suggestAccountClass('', 'Payroll Tax Payable'), 'L');
    assert.equal(suggestAccountClass('', 'Misc Widget'), 'X');

    const badIif = [
      '!TRNS\tDATE\tACCNT\tAMOUNT\tMEMO',
      '!SPL\tDATE\tACCNT\tAMOUNT\tMEMO',
      '!ENDTRNS',
      'TRNS\t01/01/2026\tCash\t100.00\tBad',
      'SPL\t01/01/2026\tSales\t-99.99\tBad',
      'ENDTRNS',
    ].join('\n');
    assert.throws(() => parseMigrationInput('qbo-iif', badIif), /unbalanced/i);

    const nestedIif = '!TRNS\tDATE\tACCNT\tAMOUNT\nTRNS\t01/01/2026\tCash\t10\nTRNS\t01/01/2026\tCash\t10\n';
    assert.throws(() => parseMigrationInput('qbo-iif', nestedIif), /Nested TRNS/);
    assert.throws(() => parseMigrationInput('qbo-iif', '!SPL\tACCNT\tAMOUNT\nSPL\tCash\t10\n'), /Orphan SPL/);
    assert.throws(() => parseMigrationInput('qbo-iif', '!TRNS\tDATE\tACCNT\tAMOUNT\nTRNS\t01/01/2026\tCash\t10\n'), /Unterminated TRNS/);
    assert.throws(() => parseMigrationInput('qbo-iif', '!TRNS\tDATE\tACCNT\tAMOUNT\nTRNS\t01/01/2026\tCash\t0\nENDTRNS\n'), /fewer than 2 splits/);
    assert.equal(parseMigrationInput('qbo-iif', 'ENDTRNS\n').warnings.length, 1);

    const badTb = 'code,name,type,debit,credit\n1000,Cash,asset,500.00,0\n3000,Equity,equity,0,499.00\n';
    assert.throws(() => parseMigrationInput('trial-balance', badTb), /out of balance/i);

    assert.throws(() => parseMoneyCentsStrict('$12.345', 'amt'), /Invalid monetary/);
    assert.equal(parseMoneyCentsStrict('($1,234.50)', 'amt'), -123_450n);
    assert.equal(parseMoneyCentsStrict('', 'amt'), 0n);
    assert.equal(normalizeImportDate('01/05/26', 'short-yr'), '2026-01-05');
    assert.throws(() => normalizeImportDate('1800-01-01', 'oor'), /Out-of-range/);
    assert.throws(() => parseMigrationInput('unknown' as 'qbo-iif', ''), /Unsupported migration source/);
    assert.throws(() => normalizeImportDate('2026-02-30', 'dt'), /Non-existent calendar date/);
    assert.throws(() => normalizeImportDate('not-a-date', 'dt'), /Invalid date/);
    assert.throws(() => parseMigrationInput('qbo-csv', new Uint8Array([0x00, 0x41])), /NUL/);

    // Symlink rejection on migration store (FM-031)
    const { dir, booksPath, books } = setupBooks();
    try {
      const target = join(dir, 'target.sqlite');
      writeFileSync(target, '');
      symlinkSync(target, join(dir, 'books.migrations.sqlite'));
      const tbCsv = 'code,name,type,debit,credit\n1000,Operating Checking,asset,100.00,0\n3000,Owner Equity,equity,0,100.00\n';
      assert.throws(() => commitMigration(books, 'trial-balance', tbCsv, { booksPath, actor: 'owner' }), /symlink/i);
    } finally {
      books.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
  it('covers QBO GL CSV, Xero TB CSV, Wave TB CSV, and CSV error branches', () => {
    const qboGl = 'Date,Num,Memo/Description,Account,Debit,Credit\n03/01/2026,JE-1,Rent,Rent Expense,1200.00,0\n03/01/2026,JE-1,Rent,Cash,0,1200.00\n';
    assert.equal(parseMigrationInput('qbo-csv', qboGl).transactions.length, 1);

    const xeroTb = 'Account Code,Account Name,Type,Debit,Credit\n1000,Bank,Asset,300.00,0\n3000,Equity,Equity,0,300.00\n';
    assert.equal(parseMigrationInput('xero-csv', xeroTb).transactions.length, 1);

    const waveTb = 'Account Name,Account Type,Debit,Credit\nCash,Asset,100.00,0\nEquity,Equity,0,100.00\n';
    assert.equal(parseMigrationInput('wave-csv', waveTb).transactions.length, 1);

    assert.throws(() => parseMigrationInput('trial-balance', 'code,name\n1000,Cash\n'), /debit and credit/);
    assert.throws(() => parseMigrationInput('trial-balance', 'code,name,type,debit,credit\n1000,Cash,asset,-10,0\n'), /Negative/);
    assert.throws(() => parseMigrationInput('qbo-csv', 'Date,Num,Account,Amount\n2026-01-01,1,Cash,100\n'), /fewer than 2 splits/);
    assert.throws(() => parseMigrationInput('qbo-csv', 'Date,Num,Account,Amount\n2026-01-01,1,Cash,100\n2026-01-01,1,Sales,-50\n'), /unbalanced/);
    assert.throws(() => parseMigrationInput('qbo-csv', 'only-header'), /at least one data row/);
  });
});
