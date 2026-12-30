import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { Books } from '../src/core/index.ts';
import { parseDollarInput, parseDollarOrZero } from '../src/close/money-input.ts';
import { loadCloseRegister } from '../src/close/register.ts';
import {
  importVendorRoster,
  proposeAssetDepreciation,
  proposeOpeningBalances,
  proposePayoutCsv,
  saveFixedAsset,
  saveVendorPayment,
  vendor1099Summary,
} from '../src/close/workpapers.ts';
import { macrsMidQuarterPct3 } from '../src/schedules/macrs-tables.ts';
import { classifyUpload } from '../src/intake/classify-upload.ts';
import { looksLikePayoutCsv, parsePayoutCsv } from '../src/intake/payout-csv.ts';
import { parseVendorRosterCsv } from '../src/intake/vendor-roster.ts';
import { propertyTagsByLine } from '../src/intake/property-tag.ts';
import { macrsNonresidentialPct3, macrsResidentialPct3, midQuarterApplies, pct3ToCents } from '../src/schedules/macrs-tables.ts';
import { importUploadedFile } from '../src/ui/api-import.ts';
import { startSaUiServer } from '../src/ui/index.ts';
import { request as httpRequest } from 'node:http';

function tmp(): string {
  return mkdtempSync(join(tmpdir(), 'sa-br-'));
}

describe('close and intake branch coverage', () => {
  it('covers dollar, register, roster, payout, classifier, and MACRS branches', () => {
    assert.equal(parseDollarOrZero('', 'x'), 0n);
    assert.equal(parseDollarInput('1,234.56', 'x'), 123456n);
    assert.throws(() => parseDollarInput('', 'cost'), /required/);
    const dir = tmp();
    try {
      const path = join(dir, 'books.sqlite');
      writeFileSync(`${path}.close.json`, '[]\n');
      assert.throws(() => loadCloseRegister(path), /JSON object/);
      writeFileSync(`${path}.close.json`, '{"schemaVersion":"nope"}\n');
      assert.throws(() => loadCloseRegister(path), /schema/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
    assert.equal(looksLikePayoutCsv(Buffer.from([0x00, 0x01])), false);
    assert.equal(looksLikePayoutCsv(Buffer.from('a,b\n')), false);
    assert.throws(() => parsePayoutCsv(Buffer.from('payout_id,arrival_date,gross_sales,processing_fees,net_bank_deposit\npo,not-a-date,1.00,0.00,1.00\n')), /unreadable date/);
    const mdy = parsePayoutCsv(Buffer.from('payout_id,arrival_date,gross_sales,processing_fees,net_bank_deposit\npo,1/26/2025,10.00,1.00,9.00\n'));
    assert.equal(mdy.rows[0]?.date, '2025-01-26');
    assert.throws(() => parseVendorRosterCsv(Buffer.from('notes\nhello\n')), /vendor id or legal name/);
    assert.equal(classifyUpload('empty.csv', Buffer.from('\n\n')), 'unparsed');
    assert.equal(classifyUpload('odd.csv', Buffer.from('foo,bar\n1,2\n')), 'unparsed');
    assert.equal(classifyUpload('notes', Buffer.from('plain engagement text\n')), 'text');
    assert.equal(propertyTagsByLine(Buffer.from([0x00, 0x01, 0x02])).size, 0);
    const july = macrsResidentialPct3(7);
    assert.equal(july[9], 3636);
    assert.equal(july[10], 3637);
    assert.equal(macrsResidentialPct3(1)[27], 1970);
    assert.equal(macrsNonresidentialPct3(12)[39], 2461);
    assert.equal(midQuarterApplies(1n, 0n), false);
    assert.throws(() => pct3ToCents(100n, -1), /percentage/);
    assert.throws(() => macrsResidentialPct3(0), /month/);
    assert.equal(macrsMidQuarterPct3(7, 4).length > 0, true);
    assert.equal(macrsMidQuarterPct3(15, 8).length > 0, true);
    assert.equal(macrsResidentialPct3(12)[28], 1667);
    assert.throws(() => parsePayoutCsv(Buffer.from('payout_id,arrival_date,gross_sales,net_bank_deposit\npo,2025-01-01,1.00,1.00\n')), /fee/);
    assert.throws(() => parseVendorRosterCsv(Buffer.from('vendor_id,legal_name,w9_on_file\n,,yes\n')), /missing an id or name|no data/);
    const blankRoster = parseVendorRosterCsv(Buffer.from('legal_name,w9_on_file,notes\n\nPat Lee,true,ok\n'));
    assert.equal(blankRoster[0]?.legalName, 'Pat Lee');
    const sparse = parsePayoutCsv(Buffer.from('payout_id,arrival_date,gross_sales,customer_refunds,processing_fees,net_bank_deposit\n\npo,2025-03-01,10.00,,1.00,9.00\n'));
    assert.equal(sparse.rows[0]?.refundCents, 0n);
    assert.equal(sparse.assumptions.some((a) => a.includes('no tax')), true);
    assert.throws(() => parsePayoutCsv(Buffer.from('arrival_date,gross_sales,processing_fees,net_bank_deposit\n2025-01-01,1.00,0.00,1.00\n')), /payout id/);
    assert.throws(() => parseVendorRosterCsv(Buffer.from('vendor_id,legal_name,w9_on_file\n\n\n')), /no data rows/);
    const idOnly = parseVendorRosterCsv(Buffer.from('vendor_id,w9_on_file\nvendor_a,yes\n'));
    assert.equal(idOnly[0]?.legalName, 'vendor_a');
  });

  it('covers import duplicates, bad CSV rows, realization files, images, and opening refusals', () => {
    const dir = tmp();
    const path = join(dir, 'books.sqlite');
    const books = Books.create(path, { name: 'Branch Co (SYNTHETIC)' });
    try {
      books.addActor({ handle: 'owner', kind: 'human', displayName: 'Owner' }, 'system');
      books.addAccount({ number: '1000', name: 'Business Checking', class: 'A' }, 'owner');
      books.addAccount({ number: '3000', name: 'Owner Equity', class: 'E' }, 'owner');
      const csv = Buffer.from('date,description,amount\n2025-01-02,Deposit,10.00\n');
      const first = importUploadedFile(books, { rootDir: dir, filename: 'bank.csv', rawBytes: csv, bankAccount: '1000', kind: 'auto', booksPath: path });
      assert.equal(first.intake.status, 'proposed');
      const dup = importUploadedFile(books, { rootDir: dir, filename: 'bank.csv', rawBytes: csv, bankAccount: '1000', kind: 'auto', booksPath: path });
      assert.equal(dup.intake.status, 'duplicate');
      const bad = importUploadedFile(books, { rootDir: dir, filename: 'bad.csv', rawBytes: Buffer.from('date,description,amount\n2025-01-02,Bad,not-money\n'), bankAccount: '1000', kind: 'auto', booksPath: path });
      assert.equal(bad.intake.status, 'unparsed');
      const lots = importUploadedFile(books, {
        rootDir: dir, filename: 'lots.csv', booksPath: path, bankAccount: '1000', kind: 'auto',
        rawBytes: Buffer.from('sale_txn_id,symbol,quantity,date_acquired,date_sold,term,basis_reported_to_irs,proceeds_box_1d,cost_basis_box_1e,wash_sale_disallowed_box_1g\ns1,ABC,1,2025-01-01,2025-01-10,SHORT_TERM,YES,10.00,9.00,0.00\n'),
      });
      assert.equal(lots.format, 'realization-csv');
      const img = importUploadedFile(books, { rootDir: dir, filename: 'r.jpg', rawBytes: Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 1]), bankAccount: '1000', kind: 'auto', booksPath: path });
      assert.equal(img.intake.status, 'stored');
      assert.throws(() => proposeOpeningBalances(books, path, { asOf: '2025-01-01', lines: [{ account: '1000', name: 'Cash', dollars: '10.00', class: 'A' }] }), /at least two/);
      assert.throws(() => proposeOpeningBalances(books, path, {
        asOf: '2025-01-01',
        lines: [
          { account: '1000', name: 'Cash', dollars: '10.00', class: 'A' },
          { account: '3000', name: 'Equity', dollars: '9.00', class: 'E' },
        ],
      }), /off by/);
      importVendorRoster(path, Buffer.from('vendor_id,legal_name,w9_on_file\nv1,Vendor One,yes\n'));
      saveVendorPayment(path, 'v1', '50.00', '1099-MISC');
      const summary = vendor1099Summary(loadCloseRegister(path), 2025);
      assert.equal(summary[0]?.form, '1099-MISC');
      const ids = proposePayoutCsv(books, Buffer.from('payout_id,arrival_date,gross_sales,customer_refunds,processing_fees,chargebacks,net_bank_deposit\npo,2025-02-01,20.00,1.00,1.00,1.00,17.00\n'), { clearing: '1050' });
      assert.equal(ids.length, 1);
      assert.throws(() => saveFixedAsset(path, { assetId: 'x', name: 'x', cost: '1.00', salvage: '0', placedInService: '2025-01-01', method: 'nope', usefulLifeYears: 5, propertyClass: '' }), /unknown depreciation/);
      assert.throws(() => proposeAssetDepreciation(books, path, 'missing', 2025), /no fixed asset/);
      saveFixedAsset(path, { assetId: 'old', name: 'Old press', cost: '100.00', salvage: '0', placedInService: '2020-01-01', method: 'macrs-5yr', usefulLifeYears: 5, propertyClass: '' });
      assert.throws(() => proposeAssetDepreciation(books, path, 'old', 2035), /no depreciation/);
      saveFixedAsset(path, { assetId: 'old', name: 'Old press replaced', cost: '100.00', salvage: '0', placedInService: '2020-01-01', method: 'macrs-5yr', usefulLifeYears: 5, propertyClass: '' });
      importVendorRoster(path, Buffer.from('vendor_id,legal_name,w9_on_file\nv1,Vendor One Updated,no\n'));
      proposeOpeningBalances(books, path, {
        asOf: '2025-01-01',
        lines: [
          { account: '1000', name: 'Business Checking', dollars: '0.00', class: 'A' },
          { account: '1000', name: 'Business Checking', dollars: '40.00', class: 'A' },
          { account: '3000', name: 'Owner Equity', dollars: '40.00', class: 'E' },
        ],
      });
      assert.throws(() => saveVendorPayment(path, 'nobody', '1.00', 'none'), /no vendor/);
    } finally {
      books.close();
      rmSync(dir, { recursive: true, force: true });
    }
    const bareDir = tmp();
    const barePath = join(bareDir, 'books.sqlite');
    const bare = Books.create(barePath, { name: 'Bare Co (SYNTHETIC)' });
    try {
      bare.addAccount({ number: '1000', name: 'Business Checking', class: 'A' }, 'system');
      bare.addAccount({ number: '3000', name: 'Owner Equity', class: 'E' }, 'system');
      const opened = proposeOpeningBalances(bare, barePath, {
        asOf: '2025-01-01',
        lines: [
          { account: '1000', name: 'Business Checking', dollars: '25.00', class: 'A' },
          { account: '3000', name: 'Owner Equity', dollars: '25.00', class: 'E' },
        ],
      });
      assert.ok(opened.proposalId > 0);
    } finally {
      bare.close();
      rmSync(bareDir, { recursive: true, force: true });
    }
  });

  it('covers close API validation branches', async () => {
    const dir = tmp();
    const path = join(dir, 'books.sqlite');
    const books = Books.create(path, { name: 'Api Branch Co (SYNTHETIC)' });
    books.addActor({ handle: 'owner', kind: 'human', displayName: 'Owner' }, 'system');
    books.close();
    const srv = await startSaUiServer({ dir, port: 0, booksPath: path });
    const headers = {
      Host: `127.0.0.1:${String(srv.port)}`,
      Origin: `http://127.0.0.1:${String(srv.port)}`,
      'Content-Type': 'application/json',
      'X-Sovereign-CSRF': srv.csrfToken,
    };
    const post = (pathname: string, body: string) => new Promise<number>((resolve, reject) => {
      const req = httpRequest({ hostname: '127.0.0.1', port: srv.port, path: pathname, method: 'POST', headers }, (res) => {
        res.resume();
        res.on('end', () => resolve(res.statusCode ?? 0));
      });
      req.on('error', reject);
      req.write(body);
      req.end();
    });
    try {
      assert.equal(await post('/api/close/opening', '{'), 400);
      assert.equal(await post('/api/close/opening', JSON.stringify({ asOf: '2025-01-01' })), 400);
      assert.equal(await post('/api/close/takeover', JSON.stringify({ aaa: 'not-money' })), 400);
      assert.equal(await post('/api/close/asset', JSON.stringify({ assetId: 'a', name: 'a', cost: 'bad', placedInService: '2025-01-01', method: 'macrs-5yr' })), 400);
      assert.equal(await post('/api/close/depreciate', JSON.stringify({ assetId: 'missing' })), 400);
      assert.equal(await post('/api/close/dispose', JSON.stringify({ assetId: 'missing', date: '2025-01-01', proceeds: '0' })), 400);
      assert.equal(await post('/api/close/loan', JSON.stringify({ loanId: 'l', name: 'l', principal: 'bad', startDate: '2025-01-01' })), 400);
      assert.equal(await post('/api/close/vendor', JSON.stringify({ vendorId: 'missing', paid: '1.00', form: 'none' })), 400);
      assert.equal(await post('/api/close/vendor', JSON.stringify({ vendorId: 'missing', paid: '1.00', form: '1099-MISC' })), 400);
      assert.equal(await post('/api/close/class', JSON.stringify({ proposalId: '1', className: 'A' })), 200);
      assert.equal(await post('/api/close/takeover', '{'), 400);
      assert.equal(await post('/api/close/asset', '{'), 400);
      assert.equal(await post('/api/close/loan', '{'), 400);
      assert.equal(await post('/api/close/depreciate', '{'), 400);
      assert.equal(await post('/api/close/dispose', '{'), 400);
      assert.equal(await post('/api/close/vendor', '{'), 400);
      assert.equal(await post('/api/close/class', '{'), 400);
      assert.equal(await post('/api/close/opening', JSON.stringify({
        asOf: '2025-01-01',
        lines: [
          { account: '4000', name: 'Sales', class: 'R', dollars: '1.00' },
          { account: '6000', name: 'Expense', class: 'X', dollars: '2.00' },
          { account: '1000', name: 'Cash', class: 'Z', dollars: '' },
        ],
      })), 400);
    } finally {
      await srv.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('refuses close APIs when no books are loaded', async () => {
    const dir = tmp();
    const srv = await startSaUiServer({ dir, port: 0 });
    try {
      const status = await new Promise<number>((resolve, reject) => {
        const req = httpRequest({
          hostname: '127.0.0.1', port: srv.port, path: '/api/close/takeover', method: 'POST',
          headers: { Host: `127.0.0.1:${String(srv.port)}`, Origin: `http://127.0.0.1:${String(srv.port)}`, 'Content-Type': 'application/json', 'X-Sovereign-CSRF': srv.csrfToken },
        }, (res) => {
          res.resume();
          res.on('end', () => resolve(res.statusCode ?? 0));
        });
        req.on('error', reject);
        req.write('{}');
        req.end();
      });
      assert.equal(status, 400);
      const preview = await new Promise<number>((resolve, reject) => {
        const req = httpRequest({
          hostname: '127.0.0.1', port: srv.port, path: '/api/source?id=S-0001', method: 'GET',
          headers: { Host: `127.0.0.1:${String(srv.port)}`, Origin: `http://127.0.0.1:${String(srv.port)}` },
        }, (res) => {
          res.resume();
          res.on('end', () => resolve(res.statusCode ?? 0));
        });
        req.on('error', reject);
        req.end();
      });
      assert.equal(preview, 400);
    } finally {
      await srv.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
