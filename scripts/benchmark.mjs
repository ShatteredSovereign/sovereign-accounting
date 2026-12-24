/**
 * Reproducible performance benchmark for sovereign-accounting core ledger
 * and client bookkeeping-software exporters (QBD .iif, QBO CSV, Xero CSV,
 * Generic Balanced GL CSV, and TaxSummaryJson v1.0).
 */
import { performance } from 'node:perf_hooks';
import {
  buildTaxSummaryJson,
  exportGenericCsvAje,
  exportQbdIifAje,
  exportQboCsvAje,
  exportXeroCsvAje,
  verifyTaxSummaryIntegrity,
} from '../dist/export/index.js';

const ENTRY_COUNT = 1_000;
const ACCOUNT_COUNT = 200;

function makeFixture() {
  const entries = [];
  for (let i = 1; i <= ENTRY_COUNT; i += 1) {
    const cents = BigInt(10_000 + (i * 37) % 90_000);
    entries.push({
      entryNo: 'JE-' + String(i).padStart(4, '0'),
      date: '2026-12-31',
      kind: 'adjusting',
      memo: 'Year-end accrual adjustment #' + String(i),
      lines: [
        { accountNumber: '6100', accountName: 'Depreciation Expense', debitCents: cents, creditCents: 0n, memo: 'Accrual debit' },
        { accountNumber: '1500', accountName: 'Accumulated Depreciation', debitCents: 0n, creditCents: cents, memo: 'Accrual credit' },
      ],
    });
  }
  const rows = [];
  let total = 0n;
  for (let i = 0; i < ACCOUNT_COUNT; i += 2) {
    const bal = BigInt(50_000 + i * 1_000);
    total += bal;
    rows.push({
      accountNumber: String(1000 + i),
      accountName: 'Asset Account ' + String(i),
      class: 'A',
      normal: 'D',
      debitCents: bal,
      creditCents: 0n,
      balanceCents: bal,
    });
    rows.push({
      accountNumber: String(4000 + i),
      accountName: 'Revenue Account ' + String(i),
      class: 'R',
      normal: 'C',
      debitCents: 0n,
      creditCents: bal,
      balanceCents: -bal,
    });
  }
  const trialBalance = { asOf: '2026-12-31', rows, totalDebitCents: total, totalCreditCents: total, balanced: true };
  return { entries, trialBalance };
}

function measure(label, count, fn) {
  const t0 = performance.now();
  const result = fn();
  const elapsedMs = performance.now() - t0;
  const opsPerSec = Math.round((count / elapsedMs) * 1000);
  return { label, count, elapsedMs: Number(elapsedMs.toFixed(2)), opsPerSec, result };
}

const { entries, trialBalance } = makeFixture();
const results = [
  measure('QuickBooks Desktop (.iif) AJE export', ENTRY_COUNT, () => exportQbdIifAje(entries)),
  measure('QuickBooks Online (CSV) AJE export', ENTRY_COUNT, () => exportQboCsvAje(entries)),
  measure('Xero Manual Journals (CSV) AJE export', ENTRY_COUNT, () => exportXeroCsvAje(entries)),
  measure('Generic Balanced GL (CSV) AJE export', ENTRY_COUNT, () => exportGenericCsvAje(entries)),
  measure('TaxSummaryJson v1.0 build + SHA-256 verify', ENTRY_COUNT, () => {
    const doc = buildTaxSummaryJson({
      entity: { name: 'Benchmark Co. LLC', entityType: 'LLC-S', accountingMethod: 'accrual' },
      taxYear: 2026,
      periodStart: '2026-01-01',
      periodEnd: '2026-12-31',
      trialBalance,
      adjustingEntries: entries,
    });
    if (!verifyTaxSummaryIntegrity(doc)) throw new Error('TaxSummaryJson integrity check failed');
    return doc;
  }),
];

const rssMb = Number((process.memoryUsage().rss / (1024 * 1024)).toFixed(1));
console.log(JSON.stringify({
  node: process.version,
  platform: process.platform + '/' + process.arch,
  entries: ENTRY_COUNT,
  accounts: ACCOUNT_COUNT,
  peakRssMb: rssMb,
  benchmarks: results.map(({ label, count, elapsedMs, opsPerSec }) => ({ label, count, elapsedMs, opsPerSec })),
}, null, 2));
