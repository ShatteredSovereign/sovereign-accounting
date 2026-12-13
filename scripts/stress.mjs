// Stress run: N entries (default 100,000), each proposed by an agent, approved and posted by a
// human, in batches. Prints timings, per-batch rates (to spot anything quadratic) and peak memory.
// Usage: node --expose-gc scripts/stress.mjs [entries]
import { mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Books } from '../src/core/index.ts';

const N = Number(process.argv[2] ?? 100_000);
const BATCH = 2_000;
const dir = mkdtempSync(join(tmpdir(), 'sa-stress-'));
const path = join(dir, 'books.sqlite');
const t = () => performance.now();
const ms = (a) => Math.round(t() - a);

try {
  const books = Books.create(path, { name: 'Stress (SYNTHETIC)' });
  books.addActor({ handle: 'pat', kind: 'human', displayName: 'Pat' });
  books.addActor({ handle: 'agent', kind: 'agent', displayName: 'Agent' });
  const accounts = ['1000', '1100', '2000', '3000', '4000', '5000', '6100', '6200', '6300', '6400'];
  for (const [i, n] of accounts.entries()) books.addAccount({ number: n, name: `Account ${n}`, class: 'AALERXXXXX'[i] }, 'pat');
  writeFileSync(join(dir, 'src.csv'), 'synthetic\n');
  const src = books.addSource({ path: join(dir, 'src.csv') }, 'pat').displayNo;

  const start = t();
  const rates = [];
  for (let done = 0; done < N; done += BATCH) {
    const b0 = t();
    books.batch(() => {
      for (let i = done; i < Math.min(N, done + BATCH); i++) {
        const amt = BigInt(1 + ((i * 7919) % 500_000));
        const p = books.propose({
          date: `2025-${String(1 + (i % 12)).padStart(2, '0')}-${String(1 + (i % 28)).padStart(2, '0')}`,
          memo: `stress ${i}`,
          lines: [{ account: accounts[i % 10], amountCents: amt }, { account: accounts[(i + 3) % 10], amountCents: -amt }],
          cites: [{ source: src }],
        }, 'agent');
        books.sign({ subject: `proposal:${p.id}`, role: 'approver', statement: 'ok', contentHash: p.contentHash }, 'pat');
        books.post(p.id, 'pat');
      }
    });
    rates.push(Math.round((BATCH / (t() - b0)) * 1000));
  }
  const postMs = ms(start);
  let a = t();
  const tb = books.trialBalance();
  const tbMs = ms(a);
  a = t();
  const gl = books.generalLedger({ account: '1000' });
  const glMs = ms(a);
  a = t();
  const report = books.verify();
  const verifyMs = ms(a);
  const head = books.head();
  books.close();
  const result = {
    entries: N,
    journalRows: head.seq,
    postMs,
    entriesPerSecond: Math.round(N / (postMs / 1000)),
    firstBatchRate: rates[0],
    lastBatchRate: rates.at(-1),
    trialBalanceMs: tbMs,
    trialBalanceBalanced: tb.balanced,
    generalLedgerMs: glMs,
    generalLedgerLines: gl[0]?.lines.length,
    verifyMs,
    verifyOk: report.ok,
    fileMB: Math.round(statSync(path).size / 1e5) / 10,
    peakRssMB: Math.round(process.resourceUsage().maxRSS / 1024),
    node: process.version,
    platform: `${process.platform}-${process.arch}`,
  };
  console.log(JSON.stringify(result, null, 2));
  if (!report.ok || !tb.balanced) process.exit(1);
} finally {
  rmSync(dir, { recursive: true, force: true });
}
