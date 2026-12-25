import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { writeTextAtomic } from '../../src/cli/atomicWriteCli.ts';
import { main, type Io } from '../../src/cli/main.ts';
import { Readable } from 'node:stream';
import { mcpServeCommand, processMcpJsonLine, runMcpStdioLoop } from '../../src/cli/mcpCli.ts';
import { Books } from '../../src/core/books.ts';
import { createAirgapBoundary } from '../../src/security/index.ts';

const dirs: string[] = [];
function makeTmp(): string {
  const d = mkdtempSync(join(tmpdir(), 'sa-cli-p1-'));
  dirs.push(d);
  return d;
}

afterEach(() => {
  while (dirs.length > 0) {
    const d = dirs.pop();
    if (d !== undefined) rmSync(d, { recursive: true, force: true });
  }
});

function captureIo(): { io: Io; out: string[]; err: string[] } {
  const out: string[] = [];
  const err: string[] = [];
  return {
    out,
    err,
    io: {
      out: (s) => out.push(s),
      err: (s) => err.push(s),
      interactive: false,
      prompt: () => Promise.resolve(''),
    },
  };
}

async function runCli(argv: string[]): Promise<{ code: number; out: string; err: string }> {
  const cap = captureIo();
  const code = await main(argv, cap.io);
  return { code, out: cap.out.join('\n'), err: cap.err.join('\n') };
}

describe('CLI wiring for templates, statements, reconcile, review-queue, backup, proforma, exports, mcp', () => {
  it('runs templates, statements, review-queue, exports, backup/verify/restore, and proforma end-to-end', async () => {
    const dir = makeTmp();
    const booksPath = join(dir, 'books.sqlite');
    assert.equal((await runCli(['init', '--name', 'Acme LLC', '--books', booksPath])).code, 0);
    assert.equal((await runCli(['actor', 'add', 'tyler', '--kind', 'human', '--name', 'Tyler', '--books', booksPath])).code, 0);

    // Templates
    const tList = await runCli(['templates', 'list', '--books', booksPath]);
    assert.equal(tList.code, 0);
    assert.match(tList.out, /sole-prop-schedule-c/);

    const tApply = await runCli(['templates', 'apply', 'personal', '--as', 'tyler', '--books', booksPath]);
    assert.equal(tApply.code, 0);
    assert.match(tApply.out, /Applied template personal/);

    // Seed one posted entry and one open proposal for statements + review-queue
    const srcFile = join(dir, 'stmt.csv');
    writeFileSync(srcFile, 'date,desc,amt\n2026-06-01,Salary,20000.00\n2026-06-02,Spend,-15000.00\n');
    const b = Books.open(booksPath);
    const src = b.addSource({ path: srcFile }, 'tyler');
    const expAcct = b.accounts().find((a) => a.class === 'X')?.number ?? '5100';
    const p1 = b.propose(
      {
        date: '2026-06-01',
        kind: 'adjusting',
        memo: 'Initial salary deposit',
        lines: [
          { account: '1000', amountCents: 2_000_000n },
          { account: '4000', amountCents: -2_000_000n },
        ],
        cites: [{ source: src.displayNo, line: 2, quote: '2026-06-01,Salary,20000.00' }],
      },
      'tyler',
    );
    b.sign({ subject: `proposal:${p1.id}`, role: 'approver', statement: 'ok', contentHash: p1.contentHash }, 'tyler');
    b.post(p1.id, 'tyler');
    b.propose(
      {
        date: '2026-06-02',
        kind: 'book',
        memo: 'Big uncategorized spend',
        lines: [
          { account: expAcct, amountCents: 1_500_000n, memo: 'uncategorised' },
          { account: '1000', amountCents: -1_500_000n },
        ],
        cites: [{ source: src.displayNo, line: 2, quote: '2026-06-01,Salary,20000.00' }],
      },
      'tyler',
    );
    b.close();

    // Statements
    for (const type of ['income', 'balance', 'six-col', 'cashflow']) {
      const rText = await runCli(['statements', '--type', type, '--format', 'text', '--books', booksPath]);
      assert.equal(rText.code, 0, rText.err);
      const rJson = await runCli(['statements', '--type', type, '--format', 'json', '--books', booksPath]);
      assert.equal(rJson.code, 0, rJson.err);
      assert.doesNotThrow(() => JSON.parse(rJson.out));
    }
    const rCash = await runCli(['statements', '--type', 'income', '--cash-basis', '--books', booksPath]);
    assert.equal(rCash.code, 0);
    assert.match(rCash.out, /Cash-Basis Summary/);
    assert.equal((await runCli(['statements', '--type', 'bogus', '--books', booksPath])).code, 2);

    // Review queue
    const rq = await runCli(['review-queue', '--high-value', '500000', '--books', booksPath]);
    assert.equal(rq.code, 0);
    assert.match(rq.out, /high/);

    // Wave & FreshBooks CLI export
    const waveOut = join(dir, 'wave.csv');
    const fbOut = join(dir, 'fb.csv');
    assert.equal((await runCli(['export', '--format', 'wave-csv', '--type', 'tb', '--out', waveOut, '--books', booksPath])).code, 0);
    assert.equal((await runCli(['export', '--format', 'freshbooks-csv', '--type', 'coa', '--out', fbOut, '--books', booksPath])).code, 0);

    // Backup / verify-backup / restore
    const backupDir = join(dir, 'backup');
    const restoreDir = join(dir, 'restored');
    assert.equal((await runCli(['backup', '--out', backupDir, '--books', booksPath])).code, 0);
    assert.equal((await runCli(['verify-backup', backupDir])).code, 0);
    assert.equal((await runCli(['restore', backupDir, '--out', restoreDir])).code, 0);
    writeFileSync(join(backupDir, 'books.sqlite'), 'tampered');
    assert.equal((await runCli(['verify-backup', backupDir])).code, 1);

    // Proforma export / import / rollforward
    const pfJson = join(dir, 'proforma.json');
    assert.equal((await runCli(['proforma', 'export', '--entity', 'Acme LLC', '--tax-year', '2025', '--out', pfJson, '--books', booksPath])).code, 0);
    const rf = await runCli(['proforma', 'rollforward', pfJson, '--tax-year', '2026', '--books', booksPath]);
    assert.equal(rf.code, 0);
    assert.equal(rf.out.includes('PY (blue)'), true);

    const legacyCsv = join(dir, 'legacy.csv');
    writeFileSync(legacyCsv, 'Account,Name,Class,Prior Balance,FS Group,Tax Line\n1000,Checking,A,500.00,Cash,Sch L\n');
    const impOut = join(dir, 'imported.json');
    assert.equal((await runCli(['proforma', 'import', legacyCsv, '--entity', 'Legacy Co', '--tax-year', '2025', '--out', impOut])).code, 0);

    // Atomic write refuses symlink targets (FM-031) and unwritable dirs
    const linkPath = join(dir, 'out-link.csv');
    symlinkSync(waveOut, linkPath);
    assert.throws(() => writeTextAtomic(linkPath, 'x'), /symbolic link/);
    assert.throws(() => writeTextAtomic(join(dir, 'missing-subdir', 'x.txt'), 'x'));

    // Prototype-safe command dispatch (FM-026)
    assert.equal((await runCli(['__proto__'])).code, 2);
    assert.equal((await runCli(['constructor'])).code, 2);
    assert.equal((await runCli(['toString'])).code, 2);
  });

  it('runs reconcile for statement and carryforward (pass and fail exit codes)', async () => {
    const dir = makeTmp();
    const booksPath = join(dir, 'books.sqlite');
    assert.equal((await runCli(['init', '--name', 'Rec Co', '--books', booksPath])).code, 0);

    const stmtPass = join(dir, 'stmt-pass.json');
    writeFileSync(
      stmtPass,
      JSON.stringify({
        account: '1000',
        statementDate: '2026-01-31',
        openingBalanceCents: 10000,
        statementEndingCents: 15000,
        statementItems: [{ id: 's1', date: '2026-01-10', amountCents: 5000, description: 'Dep' }],
        ledgerItems: [{ entryRef: 'JE-1', date: '2026-01-10', amountCents: 5000, memo: 'Dep' }],
      }),
    );
    assert.equal((await runCli(['reconcile', stmtPass, '--type', 'statement', '--books', booksPath])).code, 0);

    const stmtFail = join(dir, 'stmt-fail.json');
    writeFileSync(
      stmtFail,
      JSON.stringify({
        account: '1000',
        statementDate: '2026-01-31',
        openingBalanceCents: 10000,
        statementEndingCents: 99999,
        statementItems: [],
        ledgerItems: [],
      }),
    );
    assert.equal((await runCli(['reconcile', stmtFail, '--type', 'statement', '--books', booksPath])).code, 1);

    const cfPass = join(dir, 'cf-pass.json');
    writeFileSync(
      cfPass,
      JSON.stringify({
        priorYear: 2025,
        nextYear: 2026,
        priorRetainedEarningsCents: 10000,
        priorNetIncomeCents: 5000,
        priorDistributionsCents: 2000,
        nextOpeningRetainedEarningsCents: 13000,
        priorPermanentBalances: [{ account: '1000', class: 'A', balanceCents: 13000 }],
        nextOpeningBalances: [{ account: '1000', class: 'A', balanceCents: 13000 }],
      }),
    );
    assert.equal((await runCli(['reconcile', cfPass, '--type', 'carryforward', '--books', booksPath])).code, 0);
    assert.equal((await runCli(['reconcile', cfPass, '--type', 'nope', '--books', booksPath])).code, 2);
  });

  it('runs airgapped MCP stdio JSON-RPC 2.0 loop cleanly and fails closed on bad input', async () => {
    const dir = makeTmp();
    const booksPath = join(dir, 'books.sqlite');
    const b = Books.create(booksPath, { name: 'MCP Co' });
    const intakeDir = join(dir, 'intake');
    const stagingDir = join(dir, 'staging');
    mkdirSync(intakeDir);
    mkdirSync(stagingDir);
    const boundary = createAirgapBoundary({ intakeDir, stagingDir, network: { allowRemoteByok: false } });

    assert.equal(processMcpJsonLine(b, boundary, 'rules', '   '), null);
    const badJson = processMcpJsonLine(b, boundary, 'rules', '{not json');
    assert.equal(badJson?.error?.code, -32700);
    const badObj = processMcpJsonLine(b, boundary, 'rules', '[]');
    assert.equal(badObj?.error?.code, -32600);

    const outputs: string[] = [];
    async function* fakeStdin(): AsyncGenerator<string> {
      await Promise.resolve();
      yield JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize' });
      yield JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
      yield JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'books_status', arguments: {} } });
    }
    const count = await runMcpStdioLoop({
      books: b,
      boundary,
      instructionsText: 'rules',
      lines: fakeStdin(),
      writeLine: (line) => outputs.push(line),
    });
    const cap = captureIo();
    const fakeStream = Readable.from([
      `${JSON.stringify({ jsonrpc: '2.0', id: 9, method: 'initialize' })}\n`,
    ]);
    const code = await mcpServeCommand(
      {
        books: b,
        args: [],
        opts: { books: booksPath, json: false, 'intake-dir': intakeDir, 'staging-dir': stagingDir },
        io: cap.io,
        readFile: () => '',
      },
      fakeStream,
    );
    b.close();
    assert.equal(code, 0);
    assert.equal(cap.out.length, 1);
    assert.equal(count, 3);
    assert.equal(outputs.length, 3);
    assert.match(outputs[0] ?? '', /sovereign-accounting/);
    assert.match(outputs[2] ?? '', /MCP Co/);
  });
});
