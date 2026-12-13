import { strict as assert } from 'node:assert';
import { copyFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { main, type Io } from '../src/cli/main.ts';
import { readCsv } from '../src/core/csv.ts';
import { tempDir } from './helpers.ts';

const FIX = join(import.meta.dirname, 'fixtures', 'bank');

async function sa(args: string[]): Promise<{ code: number; out: string; err: string }> {
  const out: string[] = [];
  const err: string[] = [];
  const io: Io = { out: (t) => out.push(t), err: (t) => err.push(t), interactive: false, prompt: () => Promise.resolve('') };
  const code = await main(args, io);
  return { code, out: out.join('\n'), err: err.join('\n') };
}

async function setup() {
  const dir = tempDir();
  const B = ['--books', join(dir, 'books.sqlite')];
  await sa(['init', '--name', 'CLI Intake Co. (SYNTHETIC)', ...B]);
  await sa(['actor', 'add', 'pat', '--kind', 'human', '--name', 'Pat Example', ...B]);
  await sa(['actor', 'add', 'helper', '--kind', 'agent', '--name', 'Helper agent', ...B]);
  for (const [n, name, cls] of [['1010', 'Checking', 'A'], ['9999', 'Suspense', 'A']] as const) await sa(['account', 'add', n, name, '--class', cls, '--as', 'pat', ...B]);
  const inbox = join(dir, 'drop');
  mkdirSync(inbox);
  return { dir, B, inbox };
}

describe('cli: intake and proposals', () => {
  it('intake a folder, list proposals, show one with its file hash and line, export safe CSV', async () => {
    const { B, inbox } = await setup();
    copyFileSync(join(FIX, 'chase-checking.csv'), join(inbox, 'chase.csv'));
    copyFileSync(join(FIX, 'hostile.csv'), join(inbox, 'hostile.csv'));
    writeFileSync(join(inbox, 'receipt.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4]));
    const r = await sa(['intake', inbox, '--as', 'helper', '--bank-account', '1010', '--offset-account', '9999', ...B]);
    assert.equal(r.code, 0, r.err);
    assert.match(r.out, /added {6}chase\.csv {2}-> S-0001 {2}\(bank_csv\)/);
    assert.match(r.out, /Chase checking or savings: 3 rows 2025-01-05 to 2025-01-15, in 500\.00, out 1,004\.50; running balance ties/);
    assert.match(r.out, /proposed proposal:1 to proposal:3 \(not posted\)/);
    assert.match(r.out, /formula-looking text at line\(s\) 2, 3, 4 \(kept as plain text\)/);
    assert.match(r.out, /receipt\.png {2}-> S-0003 {2}\(image\)/);
    assert.match(r.out, /3 added, 0 duplicate, 0 skipped\./);
    assert.match(r.out, /Nothing is posted/);

    const again = await sa(['intake', inbox, '--as', 'helper', '--bank-account', '1010', '--offset-account', '9999', ...B]);
    assert.match(again.out, /0 added, 3 duplicate, 0 skipped\./);

    const list = await sa(['proposals', 'list', ...B]);
    assert.match(list.out, /proposal:3 +2025-01-05 +OFFICE RENT, SUITE 100 +1,000\.00 +helper +S-0001 line 4/);
    const legacy = await sa(['proposals', ...B]);
    assert.equal(legacy.out, list.out, '"sa proposals" still works');

    const show = await sa(['proposals', 'show', '3', ...B]);
    assert.equal(show.code, 0);
    assert.match(show.out, /where it came from:\n {2}S-0001 chase\.csv, line 4\n {4}sha256 [0-9a-f]{64}/);
    assert.match(show.out, /"OFFICE RENT, SUITE 100" \(quote checked\)/);
    assert.match(show.out, /sign-offs: none/);
    assert.equal((await sa(['proposals', 'show', 'proposal:3', ...B])).out, show.out);

    const csv = await sa(['proposals', 'list', '--csv', ...B]);
    const rows = readCsv(csv.out).map((x) => x.fields);
    assert.deepEqual(rows[0], ['proposal', 'date', 'memo', 'amount', 'proposed_by', 'posted_as', 'cites', 'content_hash']);
    const memos = rows.slice(1).map((x) => x[2]);
    assert.ok(memos.includes("'=HYPERLINK(\"http://example.invalid\",\"click\")"), 'formula neutralised');
    assert.ok(memos.includes("'@SUM(A1:A9)"));
    assert.ok(memos.includes("'+cmd|' /C calc'!A0"));
    assert.ok(rows.slice(1).every((x) => !/^[=+@]/.test(x[2] ?? '')));
    assert.equal(rows[3]?.[3], '1000.00');

    const json = JSON.parse((await sa(['proposals', 'list', '--json', ...B])).out) as unknown[];
    assert.equal(json.length, 8);
    const status = await sa(['status', ...B]);
    assert.match(status.out, /8 proposals waiting for review/);
    assert.equal((await sa(['verify', ...B])).code, 0);
  });

  it('intake --json reports each file with its checks, and works without accounts', async () => {
    const { B, inbox } = await setup();
    copyFileSync(join(FIX, 'bofa-checking.csv'), join(inbox, 'bofa.csv'));
    const r = await sa(['intake', join(inbox, 'bofa.csv'), '--as', 'helper', '--json', ...B]);
    const items = JSON.parse(r.out) as { status: string; proposals: unknown; statement: { profile: string; rows: number; checks: { balance: { status: string } } }; notes: string[] }[];
    assert.equal(items[0]?.status, 'added');
    assert.equal(items[0]?.proposals, null);
    assert.equal(items[0]?.statement.profile, 'bofa-checking');
    assert.equal(items[0]?.statement.rows, 3);
    assert.equal(items[0]?.statement.checks.balance.status, 'tied');
    assert.match(items[0]?.notes.join(' ') ?? '', /--bank-account and --offset-account/);
  });

  it('passes --profile and --date-format, and refuses bad usage', async () => {
    const { B, inbox } = await setup();
    writeFileSync(join(inbox, 'uk.csv'), 'Date,Description,Amount\n01/02/2025,Shop,-1.00\n');
    const ok = await sa(['intake', join(inbox, 'uk.csv'), '--as', 'helper', '--bank-account', '1010', '--offset-account', '9999', '--profile', 'generic', '--date-format', 'dmy', '--provenance', 'client', ...B]);
    assert.equal(ok.code, 0, ok.err);
    assert.match((await sa(['proposals', 'show', '1', ...B])).out, /2025-02-01/);
    assert.equal((await sa(['intake', '--as', 'helper', ...B])).code, 2);
    assert.equal((await sa(['intake', inbox, ...B])).code, 2);
    const bad = await sa(['intake', inbox, '--as', 'helper', '--date-format', 'yyyy', ...B]);
    assert.equal(bad.code, 2);
    assert.match(bad.err, /--date-format must be mdy, dmy or ymd/);
    const refused = await sa(['intake', inbox, '--as', 'helper', '--bank-account', '1010', ...B]);
    assert.equal(refused.code, 1);
    assert.match(refused.err, /both --bank-account and --offset-account/);
    assert.equal((await sa(['proposals', 'show', 'x', ...B])).code, 2);
    assert.equal((await sa(['proposals', 'list', '--posted', ...B])).out, 'No posted proposals.');
    assert.equal((await sa(['proposals', 'list', '--all', ...B])).code, 0);
  });

  it('skipped files show their reason', async () => {
    const { B, inbox } = await setup();
    writeFileSync(join(inbox, 'notes.txt'), 'hello');
    const r = await sa(['intake', inbox, '--as', 'helper', ...B]);
    assert.match(r.out, /skipped {4}notes\.txt: unsupported type \(text\/plain\)/);
  });
});
