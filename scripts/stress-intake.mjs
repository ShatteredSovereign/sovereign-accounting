// Intake stress run: synthetic bank CSVs of growing size (default up to the 50,000-row limit), each
// taken in with accounts so every row becomes a proposed entry. Prints parse and intake time per
// size, rows per second (to spot anything quadratic), verify time and peak memory.
// Usage: node --expose-gc scripts/stress-intake.mjs [maxRows]
import { Buffer } from 'node:buffer';
import { mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Books } from '../src/core/index.ts';
import { intake, parseBankCsv } from '../src/intake/index.ts';

const MAX = Number(process.argv[2] ?? 50_000);
const sizes = [MAX / 10, MAX / 2, MAX].map(Math.round);
const t = () => performance.now();

function csv(rows, seed) {
  const out = ['Details,Posting Date,Description,Amount,Type,Balance,Check or Slip #'];
  let bal = 1_000_000n;
  for (let i = 0; i < rows; i++) {
    const cents = BigInt(((i * 7919 + seed) % 200_000) - 100_000) || 1n;
    bal += cents;
    const abs = cents < 0n ? -cents : cents;
    const amount = (cents < 0n ? '-' : '') + String(abs / 100n) + '.' + String(abs % 100n).padStart(2, '0');
    const b = String(bal / 100n) + '.' + String(bal % 100n).padStart(2, '0');
    const day = String(1 + (i % 28)).padStart(2, '0');
    // Half the descriptions are plain (so the core checks the quote on its line), half need CSV quoting.
    const desc = i % 2 === 0 ? 'SYNTHETIC VENDOR ' + String(i) : '"SYNTHETIC VENDOR ' + String(i) + ', ""QUOTED"" #' + String(seed) + '"';
    out.push(['DEBIT', '01/' + day + '/2025', desc, amount, 'ACH', b, '', ''].join(','));
  }
  return out.join('\r\n') + '\r\n';
}

const dir = mkdtempSync(join(tmpdir(), 'sa-stress-intake-'));
try {
  const path = join(dir, 'books.sqlite');
  const books = Books.create(path, { name: 'Intake stress (SYNTHETIC)' });
  books.addActor({ handle: 'agent', kind: 'agent', displayName: 'Agent' });
  books.addAccount({ number: '1010', name: 'Checking', class: 'A' }, 'agent');
  books.addAccount({ number: '9999', name: 'Suspense', class: 'A' }, 'agent');
  const drop = join(dir, 'drop');
  mkdirSync(drop);
  const runs = [];
  for (const [k, n] of sizes.entries()) {
    const file = join(drop, 'stmt-' + String(n) + '.csv');
    writeFileSync(file, csv(n, k));
    let a = t();
    const st = parseBankCsv(Buffer.from(csv(n, k)));
    const parseMs = Math.round(t() - a);
    a = t();
    const [item] = intake(books, file, { by: 'agent', bankAccount: '1010', offsetAccount: '9999' });
    const intakeMs = Math.round(t() - a);
    if (item?.status !== 'added' || item.proposals === null) throw new Error('intake failed: ' + JSON.stringify(item?.notes));
    runs.push({
      rows: n, fileMB: Math.round(statSync(file).size / 1e5) / 10, parseMs, parseRowsPerSecond: Math.round(n / (parseMs / 1000)),
      balance: st.checks.balance.status, intakeMs, proposalsPerSecond: Math.round(n / (intakeMs / 1000)),
    });
  }
  let a = t();
  const again = intake(books, drop, { by: 'agent', bankAccount: '1010', offsetAccount: '9999' });
  const rerunMs = Math.round(t() - a);
  a = t();
  const report = books.verify();
  const verifyMs = Math.round(t() - a);
  const proposals = books.status().openProposals;
  books.close();
  const result = {
    runs, rerunAllDuplicates: again.every((i) => i.status === 'duplicate'), rerunMs, proposals, verifyMs, verifyOk: report.ok,
    booksMB: Math.round(statSync(path).size / 1e5) / 10, peakRssMB: Math.round(process.resourceUsage().maxRSS / 1024),
    node: process.version, platform: process.platform + '-' + process.arch,
  };
  console.log(JSON.stringify(result, null, 2));
  if (!report.ok || !result.rerunAllDuplicates) process.exit(1);
} finally {
  rmSync(dir, { recursive: true, force: true });
}
