import { strict as assert } from 'node:assert';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { writeFileSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { main, type Io } from '../src/cli/main.ts';
import { Books } from '../src/core/index.ts';
import {
  claimSimpleFinSetupToken,
  computeTransactionDedupeHash,
  decodeSimpleFinSetupToken,
  fetchSimpleFinAccounts,
  importBankFeedTransactions,
  parseSimpleFinAccountsJson,
  redactBankFeedSecrets,
  saveSimpleFinAccessUrl,
  syncSimpleFinTransactions,
} from '../src/intake/index.ts';
import { bankFeedFromCsv, bankFeedFromOfx } from '../src/intake/bank-feed/normalize.ts';
import { assertSafeSimpleFinUrl } from '../src/intake/bank-feed/ssrf.ts';
import type { BankFeedHttpTransport } from '../src/intake/bank-feed/types.ts';
import { tempDir } from './helpers.ts';

const CLAIM_URL = 'https://bridge.example.test/simplefin/claim/demo';
const ACCESS_URL = 'https://demo-user:demo-pass@bridge.example.test/simplefin';
const SETUP_TOKEN = Buffer.from(CLAIM_URL, 'utf8').toString('base64');

function io(): { x: Io; text: () => string; errText: () => string } {
  const out: string[] = [];
  const err: string[] = [];
  return {
    x: {
      out: (t) => out.push(t),
      err: (t) => err.push(t),
      interactive: false,
      prompt: () => Promise.resolve(''),
    },
    text: () => out.join('\n'),
    errText: () => err.join('\n'),
  };
}

async function sa(args: string[]): Promise<{ code: number; out: string; err: string }> {
  const o = io();
  const code = await main(args, o.x);
  return { code, out: o.text(), err: o.errText() };
}

function setupBooks(): { dir: string; booksPath: string; books: Books } {
  const dir = tempDir();
  const booksPath = join(dir, 'books.sqlite');
  const books = Books.create(booksPath, { name: 'Feed Test Co. (SYNTHETIC)' });
  books.addActor({ handle: 'alex', kind: 'human', displayName: 'Alex Test' }, 'system');
  books.addAccount({ number: '1000', name: 'Cash', class: 'A' }, 'alex');
  return { dir, booksPath, books };
}

function accountsJson(): string {
  return JSON.stringify({
    errors: [],
    accounts: [
      {
        id: 'CHK-1001',
        name: 'Operating Checking',
        currency: 'USD',
        balance: '8374.50',
        'available-balance': '8300.00',
        'balance-date': 1_772_323_200,
        transactions: [
          {
            id: 'TX-100',
            posted: 1_772_323_200,
            amount: '-125.50',
            description: 'Acme Office Supply',
            payee: 'Acme Office Supply',
            memo: 'Paper',
          },
          {
            id: 'TX-101',
            posted: 1_772_409_600,
            amount: '2500.00',
            description: 'Client Wire Payment',
            payee: 'Client Wire Payment',
          },
          {
            id: 'TX-PENDING',
            posted: 1_772_409_600,
            amount: '-9.99',
            description: 'Pending hold',
            pending: true,
          },
        ],
      },
    ],
  });
}

function mockTransport(handlers: {
  claimBody?: string;
  claimStatus?: number;
  accountsBody?: string;
  accountsStatus?: number;
  oversized?: boolean;
}): BankFeedHttpTransport {
  return (req) => {
    if (req.method === 'POST') {
      const body = handlers.claimBody ?? ACCESS_URL;
      return Promise.resolve({
        status: handlers.claimStatus ?? 200,
        headers: {},
        body: Buffer.from(body, 'utf8'),
      });
    }
    if (handlers.oversized === true) {
      return Promise.resolve({
        status: 200,
        headers: {},
        body: new Uint8Array(64),
      });
    }
    return Promise.resolve({
      status: handlers.accountsStatus ?? 200,
      headers: {},
      body: Buffer.from(handlers.accountsBody ?? accountsJson(), 'utf8'),
    });
  };
}

const OFX = [
  '<OFX><BANKMSGSRSV1><STMTTRNRS><STMTRS>',
  '<BANKACCTFROM><ACCTID>CHK-1001</BANKACCTFROM>',
  '<BANKTRANLIST>',
  '<STMTTRN><TRNTYPE>DEBIT<DTPOSTED>20260301<TRNAMT>-125.50<FITID>FIT-100<NAME>Acme Office Supply</STMTTRN>',
  '<STMTTRN><TRNTYPE>CREDIT<DTPOSTED>20260302<TRNAMT>2500.00<FITID>FIT-101<NAME>Client Wire Payment</STMTTRN>',
  '</BANKTRANLIST></STMTRS></STMTTRNRS></BANKMSGSRSV1></OFX>',
].join('');

describe('SimpleFIN Setup Token decode, SSRF, and claim', () => {
  it('decodes a Base64 Setup Token to an HTTPS claim URL', async () => {
    const url = await decodeSimpleFinSetupToken(SETUP_TOKEN, { resolveDns: false });
    assert.equal(url, CLAIM_URL);
  });

  it('rejects malformed tokens, non-HTTPS URLs, and private hosts', async () => {
    await assert.rejects(() => decodeSimpleFinSetupToken('%%%not-base64%%%', { resolveDns: false }), /Base64|Setup Token/);
    const httpToken = Buffer.from('http://bridge.example.test/claim', 'utf8').toString('base64');
    await assert.rejects(() => decodeSimpleFinSetupToken(httpToken, { resolveDns: false }), /HTTPS/);
    const loop = Buffer.from('https://127.0.0.1/claim', 'utf8').toString('base64');
    await assert.rejects(() => decodeSimpleFinSetupToken(loop, { resolveDns: false }), /private, loopback, or link-local/);
    const lan = Buffer.from('https://192.168.1.9/claim', 'utf8').toString('base64');
    await assert.rejects(() => decodeSimpleFinSetupToken(lan, { resolveDns: false }), /private, loopback, or link-local/);
    const link = Buffer.from('https://169.254.1.1/claim', 'utf8').toString('base64');
    await assert.rejects(() => decodeSimpleFinSetupToken(link, { resolveDns: false }), /private, loopback, or link-local/);
    await assert.rejects(
      () => assertSafeSimpleFinUrl('https://user:pass@bridge.example.test/claim', { resolveDns: false }, 'claim'),
      /must not embed credentials/,
    );
  });

  it('claims a Setup Token through an injectable transport and stores the Access URL encrypted', async () => {
    const { booksPath, books } = setupBooks();
    books.close();
    const claimed = await claimSimpleFinSetupToken(booksPath, SETUP_TOKEN, {
      transport: mockTransport({}),
      resolveDns: false,
    });
    assert.equal(claimed.claimed, true);
    const enc = readFileSync(join(booksPath, '..', '.sa-bank-feed', 'simplefin-access.enc.json'), 'utf8');
    assert.equal(enc.includes('demo-pass'), false);
    assert.equal(enc.includes(ACCESS_URL), false);
    assert.equal(enc.includes('demo-user'), false);
  });

  it('redacts Access URL credentials from error text', () => {
    const leaked = `failed GET ${ACCESS_URL} Authorization Basic ZGVtby11c2VyOmRlbW8tcGFzcw==`;
    const redacted = redactBankFeedSecrets(leaked);
    assert.equal(redacted.includes('demo-pass'), false);
    assert.equal(redacted.includes('demo-user'), false);
    assert.equal(redacted.includes(ACCESS_URL), false);
  });
});

describe('SimpleFIN /accounts parsing and integer cents', () => {
  it('parses balances and transactions as exact integer cents and skips pending rows', () => {
    const parsed = parseSimpleFinAccountsJson(accountsJson());
    assert.equal(parsed.accounts[0]?.balanceCents, 837450n);
    assert.equal(parsed.accounts[0]?.transactions.length, 2);
    assert.equal(parsed.accounts[0]?.transactions[0]?.amountCents, -12550n);
    assert.equal(parsed.accounts[0]?.transactions[1]?.amountCents, 250000n);
  });

  it('fails closed on JSON numbers for money, invalid JSON, HTTP errors, and oversized bodies', async () => {
    assert.throws(
      () => parseSimpleFinAccountsJson(JSON.stringify({
        accounts: [{ id: 'A', name: 'A', currency: 'USD', balance: 12.34, transactions: [] }],
      })),
      /decimal string/,
    );
    assert.throws(() => parseSimpleFinAccountsJson('{'), /not valid JSON/);
    await assert.rejects(
      () => fetchSimpleFinAccounts(ACCESS_URL, { startEpoch: 1, endEpoch: 2 }, {
        transport: mockTransport({ accountsStatus: 503 }),
        resolveDns: false,
      }),
      /HTTP 503/,
    );
    await assert.rejects(
      () => fetchSimpleFinAccounts(ACCESS_URL, { startEpoch: 1, endEpoch: 2 }, {
        transport: mockTransport({ oversized: true }),
        resolveDns: false,
        maxResponseBytes: 16,
      }),
      /size cap/,
    );
  });
});

describe('hash-dedupe across SimpleFIN and statement files', () => {
  it('computes a stable SHA-256 fingerprint from normalized fields', () => {
    const a = computeTransactionDedupeHash({
      accountKey: 'CHK-1001',
      postedDate: '2026-03-01',
      amountCents: -12550n,
      normalizedPayeeOrMemo: 'acme office supply',
      externalIdOrFitId: 'TX-100',
    });
    const b = computeTransactionDedupeHash({
      accountKey: 'CHK-1001',
      postedDate: '2026-03-01',
      amountCents: -12550n,
      normalizedPayeeOrMemo: 'acme office supply',
      externalIdOrFitId: 'TX-100',
    });
    assert.equal(a, b);
    assert.equal(a.length, 64);
  });

  it('makes repeated SimpleFIN syncs and overlapping OFX/QFX/QBO/CSV imports idempotent', async () => {
    const { dir, booksPath, books } = setupBooks();
    await saveSimpleFinAccessUrl(booksPath, ACCESS_URL, { resolveDns: false });
    const policy = { transport: mockTransport({}), resolveDns: false };
    const first = await syncSimpleFinTransactions(booksPath, { startEpoch: 1, endEpoch: 2 }, policy);
    const snap = join(dir, 'simplefin-accounts.json');
    writeFileSync(snap, accountsJson());
    const sourceNo = books.addSource({ path: snap, provenance: 'third_party' }, 'alex').displayNo;
    const imported = importBankFeedTransactions(first.transactions, {
      books, booksPath, actor: 'alex', bankAccount: '1000', sourceNo,
    });
    assert.equal(imported.importedCount, 2);
    assert.equal(imported.skippedDuplicateCount, 0);
    assert.match(imported.batchId, /^bf-/);

    const secondSync = await syncSimpleFinTransactions(booksPath, { startEpoch: 1, endEpoch: 2 }, policy);
    const again = importBankFeedTransactions(secondSync.transactions, {
      books, booksPath, actor: 'alex', bankAccount: '1000', sourceNo,
    });
    assert.equal(again.importedCount, 0);
    assert.equal(again.skippedDuplicateCount, 2);

    const ofxRows = bankFeedFromOfx(Buffer.from(OFX, 'utf8'), 'march.qbo', '1000');
    const ofxImport = importBankFeedTransactions(ofxRows, {
      books, booksPath, actor: 'alex', bankAccount: '1000', sourceNo,
    });
    assert.equal(ofxImport.importedCount, 0);
    assert.equal(ofxImport.skippedDuplicateCount, 2);

    const qfxImport = importBankFeedTransactions(
      bankFeedFromOfx(Buffer.from(OFX, 'utf8'), 'march.qfx', '1000'),
      { books, booksPath, actor: 'alex', bankAccount: '1000', sourceNo },
    );
    assert.equal(qfxImport.skippedDuplicateCount, 2);

    const csvPath = join(dir, 'march.csv');
    writeFileSync(csvPath, 'Date,Description,Amount\n2026-03-01,Acme Office Supply,-125.50\n2026-03-02,Client Wire Payment,2500.00\n');
    const csvImport = importBankFeedTransactions(
      bankFeedFromCsv(readFileSync(csvPath), 'CHK-1001'),
      { books, booksPath, actor: 'alex', bankAccount: '1000', sourceNo },
    );
    assert.equal(csvImport.importedCount, 0);
    assert.equal(csvImport.skippedDuplicateCount, 2);
    books.close();
  });
});

describe('CLI bank import and SimpleFIN commands', () => {
  it('prints importedCount, skippedDuplicateCount, and batchId, and never echoes secrets', async () => {
    const { dir, booksPath, books } = setupBooks();
    books.close();
    const B = ['--books', booksPath];
    const ofxPath = join(dir, 'march.ofx');
    writeFileSync(ofxPath, OFX);
    const first = await sa(['bank', 'import', ofxPath, '--as', 'alex', ...B]);
    assert.equal(first.code, 0, first.err);
    assert.match(first.out, /importedCount 2/);
    assert.match(first.out, /skippedDuplicateCount 0/);
    assert.match(first.out, /batchId bf-/);

    const second = await sa(['bank', 'import', ofxPath, '--as', 'alex', '--json', ...B]);
    assert.equal(second.code, 0, second.err);
    const parsed = JSON.parse(second.out) as { importedCount: number; skippedDuplicateCount: number; batchId: string };
    assert.equal(parsed.importedCount, 0);
    assert.equal(parsed.skippedDuplicateCount, 2);
    assert.match(parsed.batchId, /^bf-/);

    const badToken = Buffer.from('http://127.0.0.1/claim', 'utf8').toString('base64');
    const bad = await sa(['bank', 'simplefin', 'claim', '--token', badToken, ...B]);
    assert.equal(bad.code, 1);
    assert.equal(bad.err.includes(badToken), false);
    assert.equal(`${bad.out}${bad.err}`.includes('127.0.0.1'), false);
    assert.equal(`${bad.out}${bad.err}`.includes('demo-pass'), false);

    const status = await sa(['bank', 'simplefin', 'status', '--json', ...B]);
    assert.equal(status.code, 0, status.err);
    assert.equal(status.out.includes('demo-pass'), false);
    assert.equal(status.out.includes(ACCESS_URL), false);
  });
});

describe('loopback mock SimpleFIN server', () => {
  it('claims and syncs against a local fixture when loopback is explicitly allowed', async () => {
    const { booksPath, books } = setupBooks();
    books.close();
    const server: Server = createServer((req: IncomingMessage, res: ServerResponse) => {
      if (req.method === 'POST') {
        res.writeHead(200, { 'Content-Type': 'text/plain' });
        res.end(`http://127.0.0.1:${String((server.address() as { port: number }).port)}/simplefin`);
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(accountsJson());
    });
    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', () => resolve());
    });
    const port = (server.address() as { port: number }).port;
    const claimUrl = `http://127.0.0.1:${String(port)}/claim`;
    const token = Buffer.from(claimUrl, 'utf8').toString('base64');
    try {
      const claimed = await claimSimpleFinSetupToken(booksPath, token, { allowLoopbackForTests: true, resolveDns: false });
      assert.equal(claimed.claimed, true);
      const synced = await syncSimpleFinTransactions(booksPath, { startEpoch: 1, endEpoch: 2 }, {
        allowLoopbackForTests: true,
        resolveDns: false,
      });
      assert.equal(synced.transactions.length, 2);
      assert.equal(existsSync(join(booksPath, '..', '.sa-bank-feed', 'simplefin-access.enc.json')), true);
    } finally {
      await new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      });
    }
  });
});
