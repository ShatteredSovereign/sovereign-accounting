import { strict as assert } from 'node:assert';
import { writeFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { main, type Io } from '../src/cli/main.ts';
import { Books } from '../src/core/index.ts';
import { tamper, tempDir } from './helpers.ts';

function io(opts: { interactive?: boolean; answer?: (q: string) => string } = {}) {
  const out: string[] = [];
  const err: string[] = [];
  const x: Io = {
    out: (t) => out.push(t),
    err: (t) => err.push(t),
    interactive: opts.interactive ?? false,
    prompt: (q) => Promise.resolve(opts.answer ? opts.answer(q) : ''),
  };
  return { x, out, err, text: () => out.join('\n'), errText: () => err.join('\n') };
}

async function sa(args: string[], o = io()): Promise<{ code: number; out: string; err: string }> {
  const code = await main(args, o.x);
  return { code, out: o.text(), err: o.errText() };
}

function setup() {
  const dir = tempDir();
  const books = join(dir, 'books.sqlite');
  const B = ['--books', books];
  return { dir, books, B };
}

describe('cli', () => {
  it('runs the whole bookkeeping loop', async () => {
    const { dir, books, B } = setup();
    assert.equal((await sa(['init', '--name', 'CLI Test Co.', ...B])).code, 0);
    assert.equal((await sa(['actor', 'add', 'robin', '--kind', 'human', '--name', 'Robin Test', ...B])).code, 0);
    assert.equal((await sa(['actor', 'add', 'helper', '--kind', 'agent', '--name', 'Helper agent', ...B])).code, 0);
    for (const [n, name, cls] of [['1000', 'Cash', 'A'], ['6100', 'Rent', 'X'], ['4000', 'Sales', 'R']] as const) {
      assert.equal((await sa(['account', 'add', n, name, '--class', cls, '--as', 'robin', ...B])).code, 0);
    }
    const csv = join(dir, 'bank.csv');
    writeFileSync(csv, 'date,description,amount\n2025-01-03,Rent January,-1000.00\n');
    const added = await sa(['source', 'add', csv, '--as', 'robin', ...B]);
    assert.match(added.out, /Recorded S-0001/);
    const entry = join(dir, 'entry.json');
    writeFileSync(entry, JSON.stringify({ date: '2025-01-03', memo: 'Rent January', lines: [{ account: '6100', debit: '1000.00' }, { account: '1000', credit: '1000.00' }], cites: [{ source: 'S-0001', line: 2, quote: 'Rent January' }] }));
    const proposed = await sa(['propose', entry, '--as', 'helper', ...B]);
    assert.equal(proposed.code, 0);
    assert.match(proposed.out, /Nothing is posted yet/);

    const signArgs = ['sign', 'proposal:1', '--as', 'robin', '--role', 'approver', '--statement', 'Matches the bank line', ...B];
    const scripted = await sa(signArgs);
    assert.equal(scripted.code, 1);
    assert.match(scripted.err, /typed by a person in a terminal/);
    const agent = await sa(['sign', 'proposal:1', '--as', 'helper', '--role', 'approver', '--statement', 'x', ...B], io({ interactive: true }));
    assert.match(agent.err, /only humans sign/);
    const cancelled = await sa(signArgs, io({ interactive: true, answer: () => 'nope' }));
    assert.equal(cancelled.code, 1);
    assert.equal((await sa(['post', '1', '--as', 'robin', ...B])).code, 1, 'cannot post before signing');
    const signed = await sa(signArgs, io({ interactive: true, answer: (q) => /\(([0-9a-f]{8})\)/.exec(q)?.[1] ?? '' }));
    assert.equal(signed.code, 0, signed.err);
    assert.match(signed.out, /Signed: sig:1/);
    const posted = await sa(['post', 'proposal:1', '--as', 'robin', ...B]);
    assert.match(posted.out, /Posted JE-0001/);

    const tb = JSON.parse((await sa(['tb', '--json', ...B])).out) as { totalDebitCents: string; balanced: boolean };
    assert.equal(tb.totalDebitCents, '100000');
    assert.ok(tb.balanced);
    assert.match((await sa(['tb', '--as-of', '2025-12-31', ...B])).out, /Debits equal credits/);
    assert.match((await sa(['gl', '--account', '1000', ...B])).out, /-1,000.00/);
    assert.match((await sa(['gl', ...B])).out, /6100 Rent/);
    assert.match((await sa(['show', 'proposal:1', ...B])).out, /sig:1 approver by robin/);
    assert.match((await sa(['show', 'je:1', ...B])).out, /JE-0001/);
    assert.match((await sa(['show', 'src:S-0001', ...B])).out, /bank.csv/);
    assert.match((await sa(['show', 'acct:6100', ...B])).out, /6100 Rent/);
    assert.match((await sa(['show', 'tb:2025-12-31', ...B])).out, /content hash/);
    assert.equal((await sa(['show', 'sig:1', ...B])).code, 1);
    assert.equal((await sa(['show', 'je:9', ...B])).code, 1);
    for (const cmd of ['status', 'actors', 'accounts', 'sources', 'proposals']) assert.equal((await sa([cmd, ...B])).code, 0, cmd);
    assert.match((await sa(['proposals', '--posted', ...B])).out, /je:1/);
    assert.match((await sa(['proposals', '--all', ...B])).out, /proposal:1/);
    assert.match((await sa(['proposals', ...B])).out, /No open proposals/);
    const rev = await sa(['reverse', '1', '--date', '2025-01-31', '--as', 'helper', ...B]);
    assert.match(rev.out, /reverses je:1/);
    const verified = await sa(['verify', ...B]);
    assert.equal(verified.code, 0);
    const head = /head ([0-9a-f]{64})/.exec(verified.out)?.[1] ?? '';
    assert.equal((await sa(['verify', '--head', head, ...B])).code, 0);

    tamper(books, (db) => db.exec('UPDATE lines SET amount_cents = 1 WHERE line_no = 1'));
    const failed = await sa(['verify', ...B]);
    assert.equal(failed.code, 1);
    assert.match(failed.out, /FAILED/);
    assert.equal(JSON.parse((await sa(['verify', '--json', ...B])).out).ok, false);
  });

  it('refuses JSON numbers for amounts, unknown fields, and bad JSON', async () => {
    const { dir, B } = setup();
    await sa(['init', '--name', 'X', ...B]);
    await sa(['actor', 'add', 'robin', '--kind', 'human', '--name', 'Robin', ...B]);
    const cases: [unknown, RegExp][] = [
      [{ date: '2025-01-01', memo: 'm', lines: [{ account: '1', debit: 0.1 }, { account: '2', credit: 0.1 }], cites: [] }, /not as a JSON number/],
      [{ date: '2025-01-01', memo: 'm', lines: [{ account: '1', debt: '1.00' }], cites: [] }, /unknown field "debt"/],
      [{ date: '2025-01-01', memo: 'm', lines: [{ account: '1', debit: '1.00', credit: '1.00' }], cites: [] }, /exactly one/],
      [{ date: '2025-01-01', memo: 'm', lines: [{ account: '1', debit: '-1.00' }], cites: [] }, /must be positive/],
      [{ date: '2025-01-01', memo: 'm', lines: {}, cites: [] }, /needs a "lines" list/],
      [{ date: '2025-01-01', memo: 'm', lines: [], cites: {} }, /needs a "cites" list/],
      [[], /must be a JSON object/],
      [{ date: '2025-01-01', memo: 'm', lines: [], cites: [{ source: 'S-0001', where: 1 }] }, /unknown field "where"/],
    ];
    for (const [body, msg] of cases) {
      const file = join(dir, 'e.json');
      writeFileSync(file, JSON.stringify(body));
      const r = await sa(['propose', file, '--as', 'robin', ...B]);
      assert.equal(r.code, 1);
      assert.match(r.err, msg);
    }
    writeFileSync(join(dir, 'bad.json'), '{nope');
    assert.match((await sa(['propose', join(dir, 'bad.json'), '--as', 'robin', ...B])).err, /not valid JSON/);
    const withKinds = join(dir, 'k.json');
    writeFileSync(withKinds, JSON.stringify({ date: '2025-01-01', memo: 'm', kind: 'adjusting', reversesEntry: 3, lines: [{ account: '1', debit: '1.00', memo: 'x' }, { account: '2', credit: '1.00' }], cites: [{ source: 'S-0001', page: 1, line: 1, quote: 'q' }] }));
    assert.match((await sa(['propose', withKinds, '--as', 'robin', ...B])).err, /refused/);
  });

  it('usage errors exit 2 and print help', async () => {
    const { B } = setup();
    assert.equal((await sa([])).code, 2);
    assert.equal((await sa(['--help'])).code, 0);
    assert.equal((await sa(['frobnicate'])).code, 2);
    assert.equal((await sa(['init', '--bogus'])).code, 2);
    assert.equal((await sa(['init', ...B])).code, 2);
    await sa(['init', '--name', 'U', ...B]);
    assert.equal((await sa(['account', 'add', '1000', 'Cash', '--class', 'A', ...B])).code, 2, 'missing --as');
    assert.equal((await sa(['source', 'add', ...B])).code, 2);
    assert.equal((await sa(['post', 'abc', '--as', 'x', ...B])).code, 2);
    assert.equal((await sa(['example'])).code, 2);
    assert.equal((await sa(['example', 'x', '--seed', 'abc'])).code, 2);
    const json = await sa(['status', '--json', '--books', 'nowhere.sqlite']);
    assert.equal(json.code, 1);
    assert.equal(JSON.parse(json.err).error, 'NOT_FOUND');
  });

  it('builds and verifies the example books', async () => {
    const dir = tempDir();
    const folder = join(dir, 'widget-co');
    const r = await sa(['example', folder]);
    assert.equal(r.code, 0);
    assert.match(r.out, /2 proposals waiting for a human/);
    assert.ok(readdirSync(folder).includes('incoming'));
    const v = await sa(['verify', '--books', join(folder, 'books.sqlite')]);
    assert.equal(v.code, 0, v.out);
    assert.equal((await sa(['example', folder])).code, 1, 'refuses a non-empty folder');
  });

  it('actor add with a public key file', async () => {
    const { dir, B } = setup();
    const { generateKeyPairSync } = await import('node:crypto');
    const { publicKey } = generateKeyPairSync('ed25519');
    const pem = join(dir, 'pub.pem');
    writeFileSync(pem, publicKey.export({ format: 'pem', type: 'spki' }));
    await sa(['init', '--name', 'K', ...B]);
    assert.match((await sa(['actor', 'add', 'kim', '--kind', 'human', '--name', 'Kim', '--public-key', pem, ...B])).out, /with a signing key/);
    const b = Books.open(B[1] ?? '');
    assert.ok(b.actor('kim').hasKey);
    b.close();
  });
});

