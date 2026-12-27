import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { main, type Io } from '../src/cli/main.ts';
import { Books, buildBalanceSheet, buildIncomeStatement } from '../src/core/index.ts';
import { commitMigration, previewMigration } from '../src/migrations/index.ts';
import { parseInitAddress } from '../src/profile/address.ts';
import { initEntityProfileFromBooks } from '../src/profile/init.ts';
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

const PRIOR_YEAR_TB = [
  'code,name,debit,credit',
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

function openScorpBooks(prefix: string): { dir: string; booksPath: string; books: Books } {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  const booksPath = join(dir, 'books.sqlite');
  const books = Books.create(booksPath, { name: 'Buyer S-Corp (SYNTHETIC)' });
  books.addActor({ handle: 'tyler', kind: 'human', displayName: 'Tyler' });
  applyCoaTemplate(books, 's-corp', 'tyler');
  return { dir, booksPath, books };
}

describe('P1 trial-balance import preserves client COA and closes prior-year P&L', () => {
  it('keeps imported codes and names after an S-Corp template and opens 2026 with a clean P&L', () => {
    const { dir, booksPath, books } = openScorpBooks('sa-p1-tb-');
    try {
      const preview = previewMigration(books, 'trial-balance', PRIOR_YEAR_TB, '2026-01-01');
      assert.equal(preview.mappedAccounts.some((a) => a.sourceName === 'Wages' && a.targetNumber === '6100' && a.targetName === 'Wages'), true);
      assert.equal(preview.unmappedAccounts.some((a) => a.sourceName === 'Accounts Receivable' && a.suggestedCode === '1200'), true);
      const report = commitMigration(books, 'trial-balance', PRIOR_YEAR_TB, { booksPath, actor: 'tyler', openingDate: '2026-01-01' });
      assert.equal(report.trialBalanceVerified, true);
      const byNumber = new Map(books.accounts().map((a) => [a.number, a]));
      assert.equal(byNumber.get('1200')?.name, 'Accounts Receivable');
      assert.equal(byNumber.get('1100')?.name, 'Accounts Receivable');
      assert.equal(byNumber.get('6100')?.name, 'Wages');
      assert.equal(byNumber.get('6200')?.name, 'Payroll Tax Expense');
      assert.equal(byNumber.get('6300')?.name, 'Rent');
      const tb = books.trialBalance({ asOf: '2026-01-01' });
      const bs = buildBalanceSheet(tb);
      const pnl = buildIncomeStatement(tb);
      assert.equal(bs.balanced, true);
      assert.equal(bs.totalAssetsCents, bs.totalLiabilitiesAndEquityCents);
      assert.equal(tb.rows.find((r) => r.account === '3100')?.creditCents, 7_840_000n);
      assert.equal(pnl.totalRevenueCents, 0n);
      assert.equal(pnl.totalExpenseCents, 0n);
      assert.equal(pnl.netIncomeCents, 0n);
      assert.equal(books.verify().ok, true);
      assert.equal(books.renameAccount('6100', 'Wages', 'tyler').name, 'Wages');
      assert.throws(() => books.renameAccount('9999', 'Nope', 'tyler'), /does not exist/);
    } finally {
      books.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('keeps year-to-date P&L open when --preserve-pl is set', () => {
    const { dir, booksPath, books } = openScorpBooks('sa-p1-pl-');
    try {
      commitMigration(books, 'trial-balance', PRIOR_YEAR_TB, {
        booksPath, actor: 'tyler', openingDate: '2026-01-01', preservePl: true,
      });
      const pnl = buildIncomeStatement(books.trialBalance({ asOf: '2026-01-01' }));
      assert.equal(pnl.totalRevenueCents, 21_000_000n);
      assert.equal(pnl.expenses.some((r) => r.account === '6100' && r.name === 'Wages'), true);
    } finally {
      books.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('refuses to relabel a posted template account during trial-balance import', () => {
    const dir = mkdtempSync(join(tmpdir(), 'sa-p1-posted-'));
    const booksPath = join(dir, 'books.sqlite');
    const books = Books.create(booksPath, { name: 'Posted Rename Co (SYNTHETIC)' });
    books.addActor({ handle: 'tyler', kind: 'human', displayName: 'Tyler' });
    books.addAccount({ number: '1000', name: 'Cash', class: 'A' }, 'tyler');
    books.addAccount({ number: '6100', name: 'Advertising', class: 'X' }, 'tyler');
    books.addAccount({ number: '3000', name: 'Equity', class: 'E' }, 'tyler');
    try {
      const srcDir = mkdtempSync(join(tmpdir(), 'sa-p1-src-'));
      const srcPath = join(srcDir, 'note.txt');
      writeFileSync(srcPath, 'opening\n');
      const src = books.addSource({ path: srcPath }, 'tyler');
      const prop = books.propose({
        date: '2026-01-02', memo: 'Ad', lines: [
          { account: '6100', amountCents: 100n },
          { account: '1000', amountCents: -100n },
        ], cites: [{ source: src.displayNo, quote: 'opening' }],
      }, 'tyler');
      const subj = books.subject(`proposal:${String(prop.id)}`);
      books.sign({ subject: subj.ref, role: 'approver', statement: 'Approved ad', contentHash: subj.contentHash }, 'tyler');
      books.post(prop.id, 'tyler');
      const tb = 'code,name,debit,credit\n1000,Cash,100.00,0\n6100,Wages,50.00,0\n3000,Equity,0,150.00\n';
      assert.throws(() => commitMigration(books, 'trial-balance', tb, { booksPath, actor: 'tyler' }), /cannot be silently relabeled/);
      rmSync(srcDir, { recursive: true, force: true });
    } finally {
      books.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('P1 entity-profile init writes canonical structured identity', () => {
  it('infers partnership, individual, and c_corp from chart names when books are unconfigured', () => {
    const dir = mkdtempSync(join(tmpdir(), 'sa-p1-infer-'));
    try {
      const partnership = join(dir, 'p.sqlite');
      const p = Books.create(partnership, { name: 'P Co' });
      p.addAccount({ number: '3000', name: 'Partners Capital', class: 'E' }, 'system');
      p.close();
      assert.equal(initEntityProfileFromBooks({ booksPath: partnership }).entityType, 'partnership');
      const personal = join(dir, 'i.sqlite');
      const i = Books.create(personal, { name: 'I Co' });
      i.addAccount({ number: '3000', name: 'Personal Net Worth', class: 'E' }, 'system');
      i.close();
      assert.equal(initEntityProfileFromBooks({ booksPath: personal }).entityType, 'individual');
      const corp = join(dir, 'c.sqlite');
      const c = Books.create(corp, { name: 'C Co' });
      c.addAccount({ number: '3000', name: 'Common Stock', class: 'E' }, 'system');
      c.close();
      assert.equal(initEntityProfileFromBooks({ booksPath: corp }).entityType, 'c_corp');
      assert.deepEqual(parseInitAddress({ street: '1 Main', city: 'Lake Charles', state: 'la', zip: '70607' }), {
        line1: '1 Main', city: 'Lake Charles', state: 'LA', postalCode: '70607', country: 'US',
      });
      assert.deepEqual(parseInitAddress({ address: '100 Example St' }), { line1: '100 Example St', country: 'US' });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('parses a comma address and infers s_corp from configured books', () => {
    const parsed = parseInitAddress({ address: '128 Oliver St, Lake Charles, LA 70607' });
    assert.deepEqual(parsed, {
      line1: '128 Oliver St', city: 'Lake Charles', state: 'LA', postalCode: '70607', country: 'US',
    });
    const { dir, booksPath, books } = openScorpBooks('sa-p1-profile-');
    books.close();
    try {
      const ein = ['12', '3456789'].join('-');
      const profile = initEntityProfileFromBooks({
        booksPath,
        legalName: 'Buyer S-Corp LLC',
        ein,
        address: '128 Oliver St, Lake Charles, LA 70607',
        phone: '337-555-0100',
        email: 'books@example.test',
      });
      assert.equal(profile.schemaVersion, 'sovereign.entity-profile.v1');
      assert.equal(profile.entityType, 's_corp');
      assert.equal(profile.taxIds.ein, ein);
      assert.deepEqual(profile.address, parsed);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('CLI init documents flags and writes structured address from --street/--city/--state/--zip', async () => {
    const { dir, booksPath, books } = openScorpBooks('sa-p1-cli-');
    books.close();
    const profilePath = join(dir, 'entity-profile.json');
    try {
      const help = captureIo();
      assert.equal(await main(['entity-profile', '--help'], help.io), 0);
      const helpText = help.out.join('\n');
      for (const flag of ['--ein', '--entity-type', '--legal-name', '--address', '--phone', '--email', '--out']) {
        assert.match(helpText, new RegExp(flag));
      }
      const ein = ['12', '3456789'].join('-');
      assert.equal(await main([
        'entity-profile', 'init', '--file', profilePath, '--books', booksPath,
        '--legal-name', 'Buyer S-Corp LLC', '--ein', ein,
        '--street', '128 Oliver St', '--city', 'Lake Charles', '--state', 'LA', '--zip', '70607',
        '--phone', '337-555-0100', '--email', 'books@example.test',
      ], captureIo().io), 0);
      const disk = JSON.parse(readFileSync(profilePath, 'utf8')) as {
        schemaVersion: string; entityType: string; taxIds: { ein?: string };
        address: { line1?: string; city?: string; state?: string; postalCode?: string; country?: string };
      };
      assert.equal(disk.schemaVersion, 'sovereign.entity-profile.v1');
      assert.equal(disk.entityType, 's_corp');
      assert.equal(disk.taxIds.ein, ein);
      assert.equal(disk.address.line1, '128 Oliver St');
      assert.equal(disk.address.city, 'Lake Charles');
      assert.equal(disk.address.state, 'LA');
      assert.equal(disk.address.postalCode, '70607');
      assert.equal(disk.address.country, 'US');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
