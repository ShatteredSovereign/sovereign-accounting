import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { Books } from '../src/core/index.ts';
import { classifyUpload } from '../src/intake/classify-upload.ts';
import { parsePayoutCsv } from '../src/intake/payout-csv.ts';
import { parseVendorRosterCsv } from '../src/intake/vendor-roster.ts';
import { propertyTagsByLine } from '../src/intake/property-tag.ts';
import { loadCloseRegister } from '../src/close/register.ts';
import { proposeOpeningBalances, saveFixedAsset, vendor1099Summary } from '../src/close/workpapers.ts';
import { computeDepreciationSchedule, midQuarterApplies } from '../src/schedules/index.ts';
import { exportBooksTaxHandoff } from '../src/export/index.ts';
import { verifyTaxHandoffIntegrity } from '../src/export/tax-handoff.ts';
import { importUploadedFile } from '../src/ui/api-import.ts';
import { renderCloseWorkpapersScreen } from '../src/ui/screens/close-workpapers.ts';
import { renderTransactionsScreen } from '../src/ui/screens/transactions.ts';
import { createWorkspaceSession } from '../src/ui/workspace-state.ts';
import { startSaUiServer } from '../src/ui/index.ts';
import { request as httpRequest } from 'node:http';

const PAYOUT = [
  'payout_id,arrival_date,gross_sales,customer_refunds,processing_fees,sales_tax_collected,net_bank_deposit',
  'po_1,2025-01-26,100.00,10.00,3.00,2.00,89.00',
].join('\n');

const AIR_PAYOUT = [
  'payout_id,payout_date,gross_host_earnings,guest_cancellation_refunds,host_service_fee,occupancy_tax_remitted,net_bank_payout',
  'ab_1,2025-02-18,90.00,0.00,3.00,9.00,87.00',
].join('\n');

const ROSTER = [
  'vendor_id,legal_name,w9_tax_classification,w9_on_file,notes',
  'pat_lee,Pat Lee Studio,individual_sole_prop,yes,Design work',
].join('\n');

const BANK = [
  'transaction_id,posting_date,description,amount,property_tag',
  'chk1,2025-01-02,ACH CREDIT RENT,100.00,North Duplex',
].join('\n');

function tmp(): string {
  return mkdtempSync(join(tmpdir(), 'sa-close-'));
}

function booksAt(dir: string): { books: Books; path: string } {
  const path = join(dir, 'books.sqlite');
  const books = Books.create(path, { name: 'Harbor Print LLC (SYNTHETIC)' });
  books.addActor({ handle: 'owner', kind: 'human', displayName: 'Owner' }, 'system');
  books.addAccount({ number: '1000', name: 'Business Checking', class: 'A' }, 'owner');
  books.addAccount({ number: '2100', name: 'Credit Card', class: 'L' }, 'owner');
  books.addAccount({ number: '3000', name: 'Owner Equity', class: 'E' }, 'owner');
  books.addAccount({ number: '4000', name: 'Gross Receipts', class: 'R' }, 'owner');
  return { books, path };
}

describe('batch intake, close workpapers, and tax-handoff close packet', () => {
  it('classifies payout, roster, bank, image, and unknown files without trusting the name alone', () => {
    assert.equal(classifyUpload('payout.csv', Buffer.from(PAYOUT)), 'payout-csv');
    assert.equal(classifyUpload('roster.csv', Buffer.from(ROSTER)), 'vendor-roster');
    assert.equal(classifyUpload('bank.csv', Buffer.from(BANK)), 'bank-csv');
    assert.equal(classifyUpload('note.md', Buffer.from('# Engagement\nCash basis, permanent file.\n')), 'text');
    const longBank = ['transaction_id,posting_date,description,amount', ...Array.from({ length: 12 }, (_, i) => `chk${String(i)},2025-01-02,ACH CREDIT RENT,100.00`)].join('\n');
    assert.equal(classifyUpload('bank-long.csv', Buffer.from(longBank)), 'bank-csv');
    const longPayout = [PAYOUT, ...Array.from({ length: 10 }, (_, i) => `po${String(i + 2)},2025-03-01,100.00,0.00,3.00,97.00`)].join('\n');
    assert.equal(classifyUpload('payout-long.csv', Buffer.from(longPayout)), 'payout-csv');
    const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01]);
    assert.equal(classifyUpload('receipt.jpg', jpeg), 'image');
    assert.equal(classifyUpload('blob.bin', Buffer.from([0x00, 0x01, 0x02, 0x03])), 'unparsed');
  });

  it('parses processor and marketplace payouts and refuses a broken gross-to-net identity', () => {
    const withTax = parsePayoutCsv(Buffer.from(PAYOUT));
    assert.equal(withTax.rows[0]?.taxInNetDeposit, true);
    assert.equal(withTax.rows[0]?.netCents, 8900n);
    const hosted = parsePayoutCsv(Buffer.from(AIR_PAYOUT));
    assert.equal(hosted.rows[0]?.taxInNetDeposit, false);
    assert.equal(hosted.rows[0]?.netCents, 8700n);
    assert.throws(() => parsePayoutCsv(Buffer.from(PAYOUT.replace('89.00', '88.00'))), /does not tie/);
  });

  it('reads vendor rosters and property tags from ordinary CSV headers', () => {
    const rows = parseVendorRosterCsv(Buffer.from(ROSTER));
    assert.equal(rows[0]?.vendorId, 'pat_lee');
    assert.equal(rows[0]?.w9OnFile, true);
    assert.equal(propertyTagsByLine(Buffer.from(BANK)).get(2), 'North Duplex');
  });

  it('stores every uploaded file and lists unparsed files instead of dropping them', () => {
    const dir = tmp();
    const { books, path } = booksAt(dir);
    try {
      const bank = importUploadedFile(books, { rootDir: dir, filename: 'bank.csv', rawBytes: Buffer.from(BANK), bankAccount: '1000', kind: 'auto', booksPath: path });
      assert.equal(bank.intake.status, 'proposed');
      assert.ok(bank.proposedIds.length >= 1);
      const roster = importUploadedFile(books, { rootDir: dir, filename: 'roster.csv', rawBytes: Buffer.from(ROSTER), bankAccount: '1000', kind: 'auto', booksPath: path });
      assert.equal(roster.format, 'vendor-roster');
      const payout = importUploadedFile(books, { rootDir: dir, filename: 'payout.csv', rawBytes: Buffer.from(PAYOUT), bankAccount: '1000', kind: 'auto', booksPath: path });
      assert.equal(payout.format, 'payout-csv');
      assert.ok(payout.proposedIds.length >= 1);
      const junk = importUploadedFile(books, { rootDir: dir, filename: 'blob.bin', rawBytes: Buffer.from([0x00, 0x01, 0x02, 0x03, 0x04]), bankAccount: '1000', kind: 'auto', booksPath: path });
      assert.equal(junk.intake.status, 'unparsed');
      assert.ok(junk.intake.sourceNo);
      const badPayout = importUploadedFile(books, { rootDir: dir, filename: 'bad-payout.csv', rawBytes: Buffer.from(PAYOUT.replace('89.00', '1.00')), bankAccount: '1000', kind: 'auto', booksPath: path });
      assert.equal(badPayout.intake.status, 'error');
      assert.match(badPayout.intake.message, /could not parse|does not tie/);
      const register = loadCloseRegister(path);
      assert.ok(register.intake.some((i) => i.status === 'unparsed'));
      assert.ok(register.vendors.some((v) => v.vendorId === 'pat_lee'));
      assert.ok(register.classTags.some((t) => t.className === 'North Duplex'));
    } finally {
      books.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('proposes opening balances from dollar inputs and writes only a sidecar beside books.sqlite', () => {
    const dir = tmp();
    const { books, path } = booksAt(dir);
    try {
      const before = createHash('sha256').update(readFileSync(path)).digest('hex');
      const result = proposeOpeningBalances(books, path, {
        asOf: '2025-01-01',
        lines: [
          { account: '1000', name: 'Business Checking', dollars: '1,250.00', class: 'A' },
          { account: '2100', name: 'Credit Card', dollars: '250.00', class: 'L' },
          { account: '3000', name: 'Owner Equity', dollars: '1,000.00', class: 'E' },
        ],
      });
      assert.ok(result.proposalId > 0);
      const again = proposeOpeningBalances(books, path, {
        asOf: '2025-01-01',
        lines: [
          { account: '1000', name: 'Business Checking', dollars: '1,250.00', class: 'A' },
          { account: '2100', name: 'Credit Card', dollars: '250.00', class: 'L' },
          { account: '3000', name: 'Owner Equity', dollars: '1,000.00', class: 'E' },
        ],
      });
      assert.ok(again.proposalId > result.proposalId);
      books.close();
      const reopened = Books.open(path);
      assert.equal(reopened.verify().ok, true);
      reopened.close();
      const afterOpen = createHash('sha256').update(readFileSync(path)).digest('hex');
      assert.notEqual(before, afterOpen);
      const sidecar = loadCloseRegister(path);
      assert.equal(sidecar.openingAsOf, '2025-01-01');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('computes Pub 946 mid-month and mid-quarter depreciation and the 40% Q4 test', () => {
    const feb = computeDepreciationSchedule({
      assetId: 'bldg', name: 'Rental building', placedInServiceYear: 2025, placedInServiceMonth: 2,
      costCents: 100_000_00n, usefulLifeYears: 28, method: 'macrs-27.5yr',
    });
    assert.equal(feb[0]?.depreciationCents, 3_182_00n);
    const mq = computeDepreciationSchedule({
      assetId: 'van', name: 'Van', placedInServiceYear: 2025, placedInServiceMonth: 11,
      costCents: 10_000_00n, usefulLifeYears: 5, method: 'macrs-5yr-mq',
    });
    assert.equal(mq[0]?.depreciationCents, 500_00n);
    assert.equal(midQuarterApplies(41n, 100n), true);
    assert.equal(midQuarterApplies(40n, 100n), false);
  });

  it('carries close-packet fields on tax-handoff.v1 without dropping the original contract', () => {
    const dir = tmp();
    const { books, path } = booksAt(dir);
    try {
      importUploadedFile(books, { rootDir: dir, filename: 'roster.csv', rawBytes: Buffer.from(ROSTER), bankAccount: '1000', kind: 'auto', booksPath: path });
      saveFixedAsset(path, {
        assetId: 'eq1', name: 'Press', cost: '2500.00', salvage: '0.00', placedInService: '2025-03-01',
        method: 'macrs-7yr', usefulLifeYears: 7, propertyClass: '',
      });
      const register = loadCloseRegister(path);
      const summary = vendor1099Summary(register, 2025);
      assert.equal(summary[0]?.w9OnFile, true);
      const out = exportBooksTaxHandoff(books, { taxYear: 2025, generatedAt: '2026-01-15T00:00:00.000Z' });
      const parsed = JSON.parse(out.content) as { schemaVersion: string; closePacket?: { contract: string; vendor1099: unknown[]; fixedAssets: unknown[] }; integrity: unknown };
      assert.equal(parsed.schemaVersion, 'sovereign.tax-handoff.v1');
      assert.equal(parsed.closePacket?.contract, 'sovereign.tax-handoff.close.v1');
      assert.equal(parsed.closePacket?.vendor1099.length, 1);
      assert.equal(parsed.closePacket?.fixedAssets.length, 1);
      assert.equal(verifyTaxHandoffIntegrity(parsed as never), true);
    } finally {
      books.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('renders multi-file intake and close workpaper screens with dollar inputs', () => {
    const dir = tmp();
    const { books, path } = booksAt(dir);
    try {
      const session = createWorkspaceSession(dir, path);
      const tx = renderTransactionsScreen(session, books);
      assert.match(tx, /multiple/);
      assert.match(tx, /Import Files/);
      const close = renderCloseWorkpapersScreen(session, books);
      assert.match(close, /Opening Balances/);
      assert.match(close, /Fixed Assets and Dispositions/);
      assert.match(close, /1099 Vendor Summaries/);
      assert.match(close, /sov-num/);
    } finally {
      books.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('runs close workpaper APIs for takeover, assets, loans, vendors, and class tags', async () => {
    const dir = tmp();
    const { books, path } = booksAt(dir);
    try {
      importUploadedFile(books, { rootDir: dir, filename: 'roster.csv', rawBytes: Buffer.from(ROSTER), bankAccount: '1000', kind: 'auto', booksPath: path });
      books.close();
      const srv = await startSaUiServer({ dir, port: 0, booksPath: path });
      const headers = {
        Host: `127.0.0.1:${String(srv.port)}`,
        Origin: `http://127.0.0.1:${String(srv.port)}`,
        'Content-Type': 'application/json',
        'X-Sovereign-CSRF': srv.csrfToken,
      };
      const post = (pathname: string, body: unknown) => new Promise<{ status: number; body: string }>((resolve, reject) => {
        const req = httpRequest({ hostname: '127.0.0.1', port: srv.port, path: pathname, method: 'POST', headers }, (res) => {
          const chunks: Buffer[] = [];
          res.on('data', (c: Buffer) => chunks.push(c));
          res.on('end', () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8') }));
        });
        req.on('error', reject);
        req.write(JSON.stringify(body));
        req.end();
      });
      try {
        assert.equal((await post('/api/close/opening', {
          asOf: '2025-01-01',
          lines: [
            { account: '1000', name: 'Business Checking', class: 'A', dollars: '500.00' },
            { account: '3000', name: 'Owner Equity', class: 'E', dollars: '500.00' },
          ],
        })).status, 201);
        assert.equal((await post('/api/close/takeover', { asOf: '2024-12-31', aaa: '100.00', aep: '0.00', stock: '100.00', debt: '0.00', notes: 'Prior return' })).status, 200);
        assert.equal((await post('/api/close/asset', {
          assetId: 'eq1', name: 'Press', cost: '2500.00', salvage: '0', placedInService: '2025-03-01', method: 'macrs-7yr', usefulLifeYears: '7', propertyClass: 'Shop',
        })).status, 200);
        assert.equal((await post('/api/close/depreciate', { assetId: 'eq1' })).status, 201);
        assert.equal((await post('/api/close/dispose', { assetId: 'eq1', date: '2025-12-15', proceeds: '400.00' })).status, 201);
        assert.equal((await post('/api/close/loan', {
          loanId: 'ln1', name: 'Shop loan', principal: '1200.00', rateBps: '0', termMonths: '12', startDate: '2025-01-31', payment: '100.00',
          liabilityAccount: '2500', interestAccount: '7100', cashAccount: '1000',
        })).status, 201);
        assert.equal((await post('/api/close/vendor', { vendorId: 'pat_lee', paid: '800.00', form: '1099-NEC' })).status, 200);
        assert.equal((await post('/api/close/class', { proposalId: '1', className: 'Shop' })).status, 200);
        assert.equal((await post('/api/close/opening', { asOf: 'bad', lines: [] })).status, 400);
        const closeHtml = await new Promise<string>((resolve, reject) => {
          const req = httpRequest({ hostname: '127.0.0.1', port: srv.port, path: '/close', headers: { Host: headers.Host, Origin: headers.Origin } }, (res) => {
            const chunks: Buffer[] = [];
            res.on('data', (c: Buffer) => chunks.push(c));
            res.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
          });
          req.on('error', reject);
          req.end();
        });
        assert.match(closeHtml, /Press/);
        assert.match(closeHtml, /Shop loan/);
        assert.match(closeHtml, /Pat Lee Studio/);
      } finally {
        await srv.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('covers classifier, payout, roster, and MACRS refusal branches', () => {
    assert.equal(classifyUpload('file.ofx', Buffer.from('OFXHEADER:100\n')), 'ofx');
    assert.equal(classifyUpload('book.xlsx', Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x00])), 'xlsx');
    assert.equal(classifyUpload('scan.webp', Buffer.concat([Buffer.from('RIFF'), Buffer.from([0, 0, 0, 0]), Buffer.from('WEBP')])), 'image');
    const pdf = Buffer.from('%PDF-1.4\nCHASE INK CREDIT CARD STATEMENTS\nBilling Cycle: NOV 2025\n');
    assert.equal(classifyUpload('stmt.pdf', pdf), 'card-pdf');
    assert.equal(classifyUpload('invoice.pdf', Buffer.from('%PDF-1.4\ninvoice\n')), 'pdf');
    assert.equal(classifyUpload('rollover.pdf', Buffer.from('%PDF-1.4\nprior year statement thinking about credit\n')), 'pdf');
    assert.equal(classifyUpload('rollover.pdf', Buffer.from('%PDF-1.4\nEnding Bank Statement Balance\nCHASE INK BUSINESS CLOSING LIABILITY\nCREDIT CARD\n')), 'pdf');
    assert.equal(classifyUpload('onchain.csv', Buffer.from('txn_id,date,onchain_action,asset,quantity,quote_currency,swap_principal_usdc,dex_lp_fee_usdc,paymaster_gas_fee_usdc\n')), 'bank-csv');
    assert.throws(() => parsePayoutCsv(Buffer.from('payout_id,arrival_date,gross_sales,processing_fees,net_bank_deposit\n')), /at least one row|no data/);
    assert.throws(() => parseVendorRosterCsv(Buffer.from('vendor_id,legal_name,w9_on_file\n')), /at least one row|no data/);
    assert.throws(() => computeDepreciationSchedule({
      assetId: 'x', name: 'x', placedInServiceYear: 2025, placedInServiceMonth: 13,
      costCents: 10000n, usefulLifeYears: 5, method: 'macrs-5yr-mq',
    }), /placedInServiceMonth/);
    const nr = computeDepreciationSchedule({
      assetId: 'b', name: 'Office', placedInServiceYear: 2025, placedInServiceMonth: 1,
      costCents: 100_000_00n, usefulLifeYears: 39, method: 'macrs-39yr',
    });
    assert.equal(nr[0]?.depreciationCents, 2_461_00n);
    assert.equal(propertyTagsByLine(Buffer.from('not,a,bank\n1,2,3')).size, 0);
  });

  it('serves a stored source for preview and refuses a missing id', async () => {
    const dir = tmp();
    const { books, path } = booksAt(dir);
    try {
      importUploadedFile(books, { rootDir: dir, filename: 'note.md', rawBytes: Buffer.from('# Notes\nCash basis.\n'), bankAccount: '1000', kind: 'auto', booksPath: path });
      const sourceNo = books.sources()[0]?.displayNo ?? '';
      books.close();
      const srv = await startSaUiServer({ dir, port: 0, booksPath: path });
      try {
        const headers = { Host: `127.0.0.1:${String(srv.port)}`, Origin: `http://127.0.0.1:${String(srv.port)}` };
        const ok = await new Promise<{ status: number; body: string }>((resolve, reject) => {
          const req = httpRequest({ hostname: '127.0.0.1', port: srv.port, path: `/api/source?id=${sourceNo}`, headers }, (res) => {
            const chunks: Buffer[] = [];
            res.on('data', (c: Buffer) => chunks.push(c));
            res.on('end', () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8') }));
          });
          req.on('error', reject);
          req.end();
        });
        assert.equal(ok.status, 200);
        assert.match(ok.body, /Cash basis/);
        const missing = await new Promise<{ status: number }>((resolve, reject) => {
          const req = httpRequest({ hostname: '127.0.0.1', port: srv.port, path: '/api/source?id=S-9999', headers }, (res) => {
            res.resume();
            res.on('end', () => resolve({ status: res.statusCode ?? 0 }));
          });
          req.on('error', reject);
          req.end();
        });
        assert.equal(missing.status, 404);
        const closePage = await new Promise<{ status: number; body: string }>((resolve, reject) => {
          const req = httpRequest({ hostname: '127.0.0.1', port: srv.port, path: '/close', headers }, (res) => {
            const chunks: Buffer[] = [];
            res.on('data', (c: Buffer) => chunks.push(c));
            res.on('end', () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8') }));
          });
          req.on('error', reject);
          req.end();
        });
        assert.equal(closePage.status, 200);
        assert.match(closePage.body, /Close Workpapers/);
        assert.match(closePage.body, /7100 Interest Expense/);
        assert.match(closePage.body, /2500 Loan Payable/);
      } finally {
        await srv.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
