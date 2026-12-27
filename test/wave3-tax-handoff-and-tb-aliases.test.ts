import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { main, type Io } from '../src/cli/main.ts';
import { Books } from '../src/core/index.ts';
import { verifyTaxHandoffIntegrity, type TaxHandoffContract } from '../src/export/index.ts';
import { commitMigration, parseMigrationInput } from '../src/migrations/index.ts';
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

const EIN = ['12', '3456789'].join('-');

const BALANCED_TB = [
  'account_code,account_name,debit_balance,credit_balance',
  '1000,Cash,50000.00,0',
  '3000,Common Stock,0,40000.00',
  '3100,Retained Earnings,0,10000.00',
].join('\n');

function sCorpProfile(extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    schemaVersion: 'sovereign.entity-profile.v1',
    entityId: 'ent-buyer-scorp',
    legalName: 'Buyer S-Corp LLC',
    entityType: 's_corp',
    taxIds: { ein: EIN },
    accountingMethod: 'accrual',
    fiscalYearEnd: '12-31',
    address: { line1: '100 Example St', city: 'Lake Charles', state: 'LA', postalCode: '70607', country: 'US' },
    updatedAt: '2026-12-01T00:00:00.000Z',
    ...extra,
  };
}

function openScorpBooks(prefix: string): { root: string; dir: string; booksPath: string } {
  const root = mkdtempSync(join(tmpdir(), prefix));
  const dir = join(root, 'books');
  mkdirSync(dir);
  const booksPath = join(dir, 'books.sqlite');
  const books = Books.create(booksPath, { name: 'Buyer S-Corp (SYNTHETIC)' });
  books.addActor({ handle: 'tyler', kind: 'human', displayName: 'Tyler' });
  applyCoaTemplate(books, 's-corp', 'tyler');
  books.close();
  return { root, dir, booksPath };
}

describe('Wave 3 tax-handoff embeds entityType from a sibling entity profile', () => {
  it('writes entityType s_corp when entity-profile.json sits beside the books', async () => {
    const { root, dir, booksPath } = openScorpBooks('sa-w3-handoff-');
    const profilePath = join(dir, 'entity-profile.json');
    const handoffPath = join(dir, 'tax-handoff.json');
    writeFileSync(profilePath, JSON.stringify(sCorpProfile(), null, 2));
    try {
      assert.equal(await main([
        'tax-handoff', '--books', booksPath, '--tax-year', '2026', '--out', handoffPath, '--json',
      ], captureIo().io), 0);
      const handoff = JSON.parse(readFileSync(handoffPath, 'utf8')) as TaxHandoffContract;
      assert.equal(handoff.entityType, 's_corp');
      assert.equal(handoff.legalName, 'Buyer S-Corp LLC');
      assert.equal(handoff.taxIds?.ein, EIN);
      assert.equal(handoff.ein, EIN);
      assert.deepEqual(handoff.address, sCorpProfile().address);
      assert.equal(handoff.entity.entityType, 's_corp');
      assert.equal(verifyTaxHandoffIntegrity(handoff), true);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('discovers *-entity-profile.json and a parent workspace profile', async () => {
    const root = mkdtempSync(join(tmpdir(), 'sa-w3-discover-'));
    try {
      const siblingDir = join(root, 'sibling');
      mkdirSync(siblingDir);
      const siblingBooks = join(siblingDir, 'books.sqlite');
      const sibling = Books.create(siblingBooks, { name: 'Sibling S-Corp (SYNTHETIC)' });
      applyCoaTemplate(sibling, 's-corp', 'system');
      sibling.close();
      writeFileSync(join(siblingDir, 'buyer-entity-profile.json'), JSON.stringify(sCorpProfile()));
      const siblingOut = join(siblingDir, 'handoff.json');
      assert.equal(await main(['tax-handoff', '--books', siblingBooks, '--out', siblingOut], captureIo().io), 0);
      assert.equal((JSON.parse(readFileSync(siblingOut, 'utf8')) as TaxHandoffContract).entityType, 's_corp');

      const workspace = join(root, 'workspace');
      const clientDir = join(workspace, 'client');
      mkdirSync(clientDir, { recursive: true });
      const nestedBooks = join(clientDir, 'books.sqlite');
      const nested = Books.create(nestedBooks, { name: 'Workspace S-Corp (SYNTHETIC)' });
      applyCoaTemplate(nested, 's-corp', 'system');
      nested.close();
      writeFileSync(join(workspace, 'entity-profile.json'), JSON.stringify(sCorpProfile({ legalName: 'Workspace S-Corp LLC' })));
      const nestedOut = join(clientDir, 'handoff.json');
      assert.equal(await main(['tax-handoff', '--books', nestedBooks, '--out', nestedOut], captureIo().io), 0);
      const nestedHandoff = JSON.parse(readFileSync(nestedOut, 'utf8')) as TaxHandoffContract;
      assert.equal(nestedHandoff.entityType, 's_corp');
      assert.equal(nestedHandoff.legalName, 'Workspace S-Corp LLC');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('honors --entity-profile and omits entityType when no profile exists', async () => {
    const { root, dir, booksPath } = openScorpBooks('sa-w3-flag-');
    const explicit = join(dir, 'custom-profile.json');
    const missingOut = join(dir, 'no-profile.json');
    const explicitOut = join(dir, 'explicit.json');
    writeFileSync(explicit, JSON.stringify(sCorpProfile({ entityType: 'c_corp', legalName: 'Flag C-Corp LLC' })));
    try {
      assert.equal(await main(['tax-handoff', '--books', booksPath, '--out', missingOut], captureIo().io), 0);
      const bare = JSON.parse(readFileSync(missingOut, 'utf8')) as TaxHandoffContract;
      assert.equal(bare.entityType, undefined);
      assert.equal(bare.legalName, undefined);

      assert.equal(await main([
        'tax-handoff', '--books', booksPath, '--entity-profile', explicit, '--out', explicitOut,
      ], captureIo().io), 0);
      const flagged = JSON.parse(readFileSync(explicitOut, 'utf8')) as TaxHandoffContract;
      assert.equal(flagged.entityType, 'c_corp');
      assert.equal(flagged.legalName, 'Flag C-Corp LLC');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe('Wave 3 trial-balance debit_balance / credit_balance headers', () => {
  it('imports account_code,account_name,debit_balance,credit_balance and balances', () => {
    const parsed = parseMigrationInput('trial-balance', BALANCED_TB);
    assert.equal(parsed.accounts.length, 3);
    assert.equal(parsed.accounts[0]?.name, 'Cash');
    const dir = mkdtempSync(join(tmpdir(), 'sa-w3-tb-bal-'));
    const booksPath = join(dir, 'books.sqlite');
    const books = Books.create(booksPath, { name: 'Balance Alias Co (SYNTHETIC)' });
    books.addActor({ handle: 'tyler', kind: 'human', displayName: 'Tyler' });
    try {
      const report = commitMigration(books, 'trial-balance', BALANCED_TB, {
        booksPath, actor: 'tyler', openingDate: '2026-01-01', preservePl: true,
      });
      assert.equal(report.trialBalanceVerified, true);
      const tb = books.trialBalance({ asOf: '2026-01-01' });
      assert.equal(tb.balanced, true);
      assert.equal(tb.rows.find((r) => r.account === '1000')?.debitCents, 5_000_000n);
    } finally {
      books.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('accepts debitbalance, ending_debit, and ending_credit aliases', () => {
    const compact = 'code,name,debitbalance,creditbalance\n1000,Cash,25.00,0\n3000,Equity,0,25.00\n';
    const ending = 'code,name,ending_debit,ending_credit\n1000,Cash,40.00,0\n3000,Equity,0,40.00\n';
    assert.equal(parseMigrationInput('trial-balance', compact).accounts.length, 2);
    assert.equal(parseMigrationInput('trial-balance', ending).accounts.length, 2);
  });

  it('still refuses a CSV whose headers match 0 accounts', () => {
    const bad = 'foo,bar,debit_balance,credit_balance\n1000,Cash,100.00,0\n3000,Equity,0,100.00\n';
    assert.throws(() => parseMigrationInput('trial-balance', bad), /imported 0 accounts/);
  });

  it('CLI migrate import accepts debit_balance headers and exits 0', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'sa-w3-tb-cli-'));
    const booksPath = join(dir, 'books.sqlite');
    const tbPath = join(dir, 'prior-year-tb.csv');
    writeFileSync(tbPath, BALANCED_TB);
    try {
      assert.equal(await main(['init', '--name', 'Alias Import Co', '--books', booksPath], captureIo().io), 0);
      assert.equal(await main(['actor', 'add', 'tyler', '--kind', 'human', '--name', 'Tyler', '--books', booksPath], captureIo().io), 0);
      const imported = captureIo();
      assert.equal(await main([
        'migrate', 'import', tbPath, '--source', 'trial-balance', '--preserve-pl', '--as', 'tyler', '--books', booksPath,
      ], imported.io), 0);
      assert.match(imported.out.join('\n'), /trial balance verified: true/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
