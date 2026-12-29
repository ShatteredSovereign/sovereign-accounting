import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { main, type Io } from '../src/cli/main.ts';
import { Books, buildBalanceSheet, buildIncomeStatement } from '../src/core/index.ts';
import { TAX_HANDOFF_SCHEMA_VERSION } from '../src/export/tax-handoff.ts';
import { commitMigration } from '../src/migrations/index.ts';
import { suggestAccountClass } from '../src/migrations/sanitize.ts';
import { listSuspenseItems } from '../src/recode/index.ts';
import { startSaUiServer } from '../src/ui/index.ts';
import { EMBEDDED_LICENSE_PUBLIC_KEY } from '../src/support/license-public-key.ts';

function captureIo(): { io: Io; out: string[]; err: string[] } {
  const out: string[] = [];
  const err: string[] = [];
  return {
    out,
    err,
    io: { out: (s) => out.push(s), err: (s) => err.push(s), interactive: false, prompt: () => Promise.resolve('') },
  };
}

const SCORP_TB = [
  'code,name,debit,credit',
  '1000,Cash,50000.00,0',
  '1200,AR,12000.00,0',
  '1500,Equipment,186400.00,0',
  '1510,Accumulated Depreciation,0,42000.00',
  '2000,AP,0,18000.00',
  '3000,Common Stock,0,110000.00',
  '3100,Retained Earnings,0,25000.00',
  '4000,Revenue,0,210000.00',
  '5000,COGS,80000.00,0',
  '6100,Wages,39400.00,0',
  '6200,Payroll Tax Expense,27100.00,0',
  '6300,Rent,10100.00,0',
].join('\n');

describe('P0 trial-balance classification uses account-number prefixes', () => {
  it('classifies the reproduced S-Corp names by code, not by tax/equipment keywords', () => {
    assert.equal(suggestAccountClass('', 'Equipment', '1500'), 'A');
    assert.equal(suggestAccountClass('', 'Accumulated Depreciation', '1510'), 'A');
    assert.equal(suggestAccountClass('', 'Common Stock', '3000'), 'E');
    assert.equal(suggestAccountClass('', 'Payroll Tax Expense', '6200'), 'X');
    assert.equal(suggestAccountClass('expense', 'Cash', '1000'), 'X');
    assert.equal(suggestAccountClass('', 'Payroll Tax Payable'), 'L');
  });

  it('imports a full S-Corp trial balance into a balanced BS and a P&L with no BS accounts', () => {
    const dir = mkdtempSync(join(tmpdir(), 'sa-scorp-tb-'));
    const booksPath = join(dir, 'books.sqlite');
    const books = Books.create(booksPath, { name: 'S-Corp TB Co (SYNTHETIC)' });
    books.addActor({ handle: 'tyler', kind: 'human', displayName: 'Tyler' });
    try {
      const report = commitMigration(books, 'trial-balance', SCORP_TB, { booksPath, actor: 'tyler', openingDate: '2026-01-01' });
      assert.equal(report.trialBalanceVerified, true);
      const tb = books.trialBalance();
      const byNumber = new Map(books.accounts().map((a) => [a.number, a]));
      assert.equal(byNumber.get('1500')?.class, 'A');
      assert.equal(byNumber.get('1510')?.class, 'A');
      assert.equal(byNumber.get('3000')?.class, 'E');
      assert.equal(byNumber.get('6200')?.class, 'X');
      const bs = buildBalanceSheet(tb);
      const pnl = buildIncomeStatement(tb);
      assert.equal(bs.balanced, true);
      assert.equal(bs.assets.some((r) => r.account === '1500' || r.account === '1510'), true);
      assert.equal(bs.liabilities.some((r) => r.account === '6200'), false);
      assert.equal(pnl.expenses.some((r) => r.account === '1500' || r.account === '1510' || r.account === '3000'), false);
      assert.equal(pnl.totalRevenueCents, 0n);
      assert.equal(pnl.totalExpenseCents, 0n);
      assert.equal(pnl.netIncomeCents, 0n);
      assert.equal(bs.assets.some((r) => r.class !== 'A'), false);
      assert.equal([...pnl.revenue, ...pnl.expenses].some((r) => r.class === 'A' || r.class === 'L' || r.class === 'E'), false);
    } finally {
      books.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('P0 sa recode clears bank-intake suspense', () => {
  it('lists and recodes intake proposals so the trial balance has zero suspense', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'sa-recode-'));
    const booksPath = join(dir, 'books.sqlite');
    const csvPath = join(dir, 'bank.csv');
    writeFileSync(csvPath, 'date,description,amount\n2026-01-03,Office Depot,-42.10\n2026-01-04,Client payment,100.00\n');
    try {
      assert.equal(await main(['init', '--name', 'Recode Co', '--books', booksPath], captureIo().io), 0);
      assert.equal(await main(['actor', 'add', 'tyler', '--kind', 'human', '--name', 'Tyler', '--books', booksPath], captureIo().io), 0);
      assert.equal(await main(['account', 'add', '1000', 'Checking', '--class', 'A', '--as', 'tyler', '--books', booksPath], captureIo().io), 0);
      assert.equal(await main(['account', 'add', '6100', 'Office', '--class', 'X', '--as', 'tyler', '--books', booksPath], captureIo().io), 0);
      assert.equal(await main(['account', 'add', '4000', 'Revenue', '--class', 'R', '--as', 'tyler', '--books', booksPath], captureIo().io), 0);
      assert.equal(await main(['account', 'add', '6900', 'Uncategorized Suspense', '--class', 'X', '--as', 'tyler', '--books', booksPath], captureIo().io), 0);
      assert.equal(await main(['intake', csvPath, '--as', 'tyler', '--bank-account', '1000', '--offset-account', '6900', '--books', booksPath], captureIo().io), 0);

      const listed = captureIo();
      assert.equal(await main(['recode', 'list', '--books', booksPath, '--json'], listed.io), 0);
      const items = JSON.parse(listed.out.join('')) as { id: number }[];
      assert.equal(items.length, 2);

      assert.equal(await main(['recode', String(items[0]!.id), '--account', '6100', '--as', 'tyler', '--books', booksPath], captureIo().io), 0);
      assert.equal(await main(['recode', '--pattern', 'Client', '--account', '4000', '--as', 'tyler', '--books', booksPath], captureIo().io), 0);

      const books = Books.open(booksPath);
      try {
        assert.equal(listSuspenseItems(books).length, 0);
        assert.equal(books.proposals('posted').length, 0, 'recode must leave replacements pending for TTY sign-off');
        for (const prop of books.proposals('open')) {
          const ref = `proposal:${String(prop.id)}`;
          books.sign({ subject: ref, role: 'approver', statement: 'recode checked', contentHash: books.subject(ref).contentHash }, 'tyler');
          books.post(prop.id, 'tyler');
        }
        const tb = books.trialBalance();
        assert.equal(tb.balanced, true);
        assert.equal(tb.rows.some((r) => r.account === '6900' && r.balanceCents !== 0n), false);
        assert.equal(books.verify().ok, true);
      } finally {
        books.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('P1 interactive UI, entity-profile init, and tax-handoff schema', () => {
  it('serves journal, import, recode, and license endpoints and rejects bad input', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'sa-buyer-ui-'));
    const booksPath = join(dir, 'books.sqlite');
    const books = Books.create(booksPath, { name: 'Buyer UI Co (SYNTHETIC)' });
    books.addActor({ handle: 'tyler', kind: 'human', displayName: 'Tyler' });
    books.addAccount({ number: '1000', name: 'Cash', class: 'A' }, 'tyler');
    books.addAccount({ number: '6100', name: 'Rent', class: 'X' }, 'tyler');
    books.addAccount({ number: '6900', name: 'Uncategorized Suspense', class: 'X' }, 'tyler');
    books.close();

    const srv = await startSaUiServer({ host: '127.0.0.1', port: 0, dir, booksPath, dataDir: dir });
    const base = srv.url.endsWith('/') ? srv.url : `${srv.url}/`;
    const headers = { host: `127.0.0.1:${String(srv.port)}`, origin: srv.url, 'x-sovereign-csrf': srv.csrfToken, 'content-type': 'application/json' };
    try {
      const home = await fetch(base, { headers: { host: headers.host } });
      const html = await home.text();
      assert.match(html, /journal-entry-form/);
      assert.match(html, /import-dropzone/);
      assert.match(html, /Suspense \/ Proposal Recode Queue/);
      assert.equal(html.includes('<button'), true);

      const licensePage = await fetch(`${base}license`, { headers: { host: headers.host } });
      const licenseHtml = await licensePage.text();
      assert.equal(licenseHtml.includes(EMBEDDED_LICENSE_PUBLIC_KEY), false);
      assert.match(licenseHtml, /Your license can be checked on this computer without an internet connection\./);
      assert.match(licenseHtml, /Check for Updates/);

      const unbalanced = await fetch(`${base}api/journal`, {
        method: 'POST', headers, body: JSON.stringify({ date: '2026-01-05', memo: 'Bad', citation: 'note', lines: [{ account: '6100', debit: '10.00', credit: '' }, { account: '1000', debit: '', credit: '9.00' }] }),
      });
      assert.equal(unbalanced.status, 400);

      const posted = await fetch(`${base}api/journal`, {
        method: 'POST', headers, body: JSON.stringify({ date: '2026-01-05', memo: 'January rent', citation: 'Lease note January rent', lines: [{ account: '6100', debit: '1800.00', credit: '' }, { account: '1000', debit: '', credit: '1800.00' }] }),
      });
      assert.equal(posted.status, 201);

      const tbCsv = 'code,name,debit,credit\n1200,AR,100.00,0\n3000,Common Stock,0,100.00\n';
      const imported = await fetch(`${base}api/import`, {
        method: 'POST', headers, body: JSON.stringify({ filename: 'prior-year-tb.csv', content: tbCsv, kind: 'trial-balance' }),
      });
      assert.equal(imported.status, 201);

      const bank = await fetch(`${base}api/import`, {
        method: 'POST', headers, body: JSON.stringify({ filename: 'bank.csv', content: 'date,description,amount\n2026-02-01,Mystery vendor,-12.00\n', bankAccount: '1000' }),
      });
      assert.equal(bank.status, 201);

      const queue = await fetch(`${base}api/recode/queue`, { headers: { host: headers.host } });
      assert.equal(queue.status, 200);
      const q = await queue.json() as { items: { id: number; kind: string }[] };
      assert.equal(q.items.length > 0, true);
      const recoded = await fetch(`${base}api/recode`, {
        method: 'POST', headers, body: JSON.stringify({ kind: q.items[0]!.kind, id: q.items[0]!.id, account: '6100' }),
      });
      assert.equal(recoded.status, 200);

      const status = await fetch(`${base}api/license/status`, { headers: { host: headers.host } });
      assert.equal(status.status, 200);
      const badKey = await fetch(`${base}api/license/activate`, { method: 'POST', headers, body: JSON.stringify({ licenseKey: 'not-a-key' }) });
      assert.equal(badKey.status, 400);
    } finally {
      await srv.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('initializes entity-profile.v1 from books and exports tax-handoff.v1 with structured rows', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'sa-profile-handoff-'));
    const booksPath = join(dir, 'books.sqlite');
    const profilePath = join(dir, 'entity-profile.json');
    const handoffPath = join(dir, 'tax-handoff.json');
    try {
      assert.equal(await main(['init', '--name', 'Handoff Co', '--books', booksPath], captureIo().io), 0);
      assert.equal(await main(['actor', 'add', 'tyler', '--kind', 'human', '--name', 'Tyler', '--books', booksPath], captureIo().io), 0);
      const tbPath = join(dir, 'prior-year-tb.csv');
      writeFileSync(tbPath, SCORP_TB);
      assert.equal(await main(['migrate', 'import', tbPath, '--source', 'trial-balance', '--as', 'tyler', '--books', booksPath], captureIo().io), 0);
      const ein = ['12', '3456789'].join('-');
      const init = captureIo();
      assert.equal(await main(['entity-profile', 'init', '--file', profilePath, '--books', booksPath, '--name', 'Handoff Co LLC', '--entity-type', 's_corp', '--ein', ein, '--fiscal-year-end', '12-31', '--address', '100 Example St'], init.io), 0);
      const profile = JSON.parse(readFileSync(profilePath, 'utf8')) as { schemaVersion: string; legalName: string; entityType: string; taxIds: { ein?: string }; fiscalYearEnd: string; address: unknown };
      assert.equal(profile.schemaVersion, 'sovereign.entity-profile.v1');
      assert.equal(profile.legalName, 'Handoff Co LLC');
      assert.equal(profile.entityType, 's_corp');
      assert.equal(profile.taxIds.ein, ein);
      assert.equal(profile.fiscalYearEnd, '12-31');

      const exported = captureIo();
      assert.equal(await main(['tax-handoff', '--books', booksPath, '--tax-year', '2026', '--out', handoffPath, '--json'], exported.io), 0);
      const handoff = JSON.parse(readFileSync(handoffPath, 'utf8')) as { schemaVersion: string; entityType?: string; trialBalance: { accountCode: string; name: string; class: string; debitCents: number; creditCents: number; balanceCents: number }[] };
      assert.equal(handoff.schemaVersion, TAX_HANDOFF_SCHEMA_VERSION);
      assert.equal(handoff.entityType, 's_corp');
      const equipment = handoff.trialBalance.find((r) => r.accountCode === '1500');
      assert.equal(equipment?.name, 'Equipment');
      assert.equal(equipment?.class, 'A');
      assert.equal(typeof equipment?.debitCents, 'number');
      assert.equal(typeof equipment?.balanceCents, 'number');
      const books = Books.open(booksPath);
      try {
        assert.equal(books.accounts().some((a) => a.number === '6200' && a.class === 'X'), true);
      } finally {
        books.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
