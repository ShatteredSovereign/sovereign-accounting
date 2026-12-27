// Smoke test of the published shape: pack the package, install the tarball into an empty project,
// build the example books, verify them, then tamper twice and expect verify to fail each time.
import { spawnSync } from 'node:child_process';
import { appendFileSync, chmodSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const root = new URL('..', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');
const win = process.platform === 'win32';
const work = mkdtempSync(join(tmpdir(), 'sa-smoke-'));

function run(cmd, args, cwd, expectCode = 0) {
  const r = spawnSync(cmd, args, { cwd, encoding: 'utf8', shell: win });
  if (r.status !== expectCode) {
    console.error(`${cmd} ${args.join(' ')} exited ${r.status}, expected ${expectCode}\n${r.stdout}\n${r.stderr}`);
    process.exit(1);
  }
  return r.stdout;
}

try {
  run('npm', ['pack', '--pack-destination', work, '--silent'], root);
  const tgz = readdirSync(work).find((f) => f.endsWith('.tgz'));
  if (!tgz) throw new Error('npm pack produced no tarball');
  const app = join(work, 'app');
  mkdirSync(app);
  run('npm', ['init', '-y'], app);
  run('npm', ['install', join(work, tgz), '--no-audit', '--no-fund'], app);
  writeFileSync(join(app, 'root-export-check.mjs'),
    'const m = await import("sovereign-accounting");\n'
    + 'if (typeof m.Books !== "function") throw new Error("root export missing Books");\n');
  run(process.execPath, ['root-export-check.mjs'], app);
  run('npx', ['sa', 'example', 'demo'], app);
  const books = join('demo', 'books.sqlite');
  run('npx', ['sa', 'verify', '--books', books], app);

  // Intake through the packed package: a synthetic Chase-layout CSV becomes three proposals,
  // a second run stores and proposes nothing, the CSV export neutralises a formula, verify passes.
  writeFileSync(join(app, 'stmt.csv'), 'Details,Posting Date,Description,Amount,Type,Balance,Check or Slip #\r\n'
    + 'DEBIT,01/15/2026,=HYPERLINK("x"),-4.50,DEBIT_CARD,5195.50,,\r\nCREDIT,01/10/2026,DEPOSIT,2500.00,ACH_CREDIT,5200.00,,\r\n'
    + 'DEBIT,01/05/2026,SUPPLIES,-100.00,DEBIT_CARD,2700.00,,\r\n');
  run('npx', ['sa', 'account', 'add', '9999', 'Suspense', '--class', 'A', '--as', 'pat', '--books', books], app);
  const first = run('npx', ['sa', 'intake', 'stmt.csv', '--as', 'ledger-agent', '--bank-account', '1000', '--offset-account', '9999', '--books', books], app);
  if (!/1 added/.test(first) || !/running balance ties/.test(first)) throw new Error('intake did not add the CSV:\n' + first);
  const second = run('npx', ['sa', 'intake', 'stmt.csv', '--as', 'ledger-agent', '--bank-account', '1000', '--offset-account', '9999', '--books', books], app);
  if (!/1 duplicate/.test(second)) throw new Error('second intake was not a duplicate:\n' + second);
  const csv = run('npx', ['sa', 'proposals', 'list', '--csv', '--books', books], app);
  if (!csv.includes("'=HYPERLINK") || /(^|,)=HYPERLINK/m.test(csv)) throw new Error('CSV export did not neutralise a formula:\n' + csv);
  run('npx', ['sa', 'verify', '--books', books], app);

  // Tamper 1: change a stored source file.
  const sourcesDir = join(app, 'demo', 'sources');
  const sub = readdirSync(sourcesDir)[0];
  const file = join(sourcesDir, sub, readdirSync(join(sourcesDir, sub))[0]);
  chmodSync(file, 0o644);
  appendFileSync(file, 'x');
  run('npx', ['sa', 'verify', '--books', books], app, 1);

  // Tamper 2 (on a fresh copy): edit a journal row with the triggers dropped.
  run('npx', ['sa', 'example', 'demo2'], app);
  writeFileSync(join(app, 'tamper.mjs'), `
    import { DatabaseSync } from 'node:sqlite';
    const db = new DatabaseSync('demo2/books.sqlite');
    db.exec('DROP TRIGGER journal_no_update');
    db.exec("UPDATE journal SET ts = '2000-01-01T00:00:00.000Z' WHERE seq = 10");
    db.close();`);
  run(process.execPath, ['tamper.mjs'], app);
  run('npx', ['sa', 'verify', '--books', join('demo2', 'books.sqlite')], app, 1);
  console.log('smoke: pack, install, example, verify, intake and both tamper checks passed');
} finally {
  rmSync(work, { recursive: true, force: true, maxRetries: 5 });
}
