import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import {
  CostingStore,
  costingStorePath,
  importTimeBillingHandoff,
  parseTimeBillingHandoff,
} from '../../src/costing/index.ts';

describe('Job & Cost Accounting + sovereign.time-billing.v1 (src/costing/)', () => {
  it('tracks jobs, WIP, labor burden, realization, and imports sealed time-billing handoffs idempotently', () => {
    const dir = mkdtempSync(join(tmpdir(), 'sa-costing-'));
    const booksPath = join(dir, 'books.sqlite');
    const store = CostingStore.open(booksPath);
    try {
      const job = store.upsertJob({
        jobId: 'ENG-2026-01',
        name: 'Annual Review — Gulf Island',
        kind: 'engagement',
        clientRef: 'gulf-island',
        budgetHoursHundredths: 10000,
        budgetCostCents: 1_000_000n,
        laborBurdenBps: 2500,
      });
      assert.equal(job.jobId, 'ENG-2026-01');
      assert.equal(store.listJobs().length, 1);

      // Update job
      const updated = store.upsertJob({
        jobId: 'ENG-2026-01',
        name: 'Annual Review — Gulf Island (Updated)',
        kind: 'engagement',
        laborBurdenBps: 2500,
        budgetCostCents: 1_200_000n,
      });
      assert.equal(updated.name, 'Annual Review — Gulf Island (Updated)');

      // Direct expense entry
      store.recordCostEntry({
        jobId: 'ENG-2026-01',
        entryDate: '2026-02-01',
        kind: 'expense',
        amountCents: 50_000n,
        memo: 'Confirmation fees',
      });

      const handoff = {
        schema: 'sovereign.time-billing.v1',
        handoffId: 'tb-2026-02-w1',
        generatedAt: '2026-02-15T12:00:00Z',
        approvedHours: [
          {
            employeeId: 'emp-1',
            employeeName: 'Jane CPA',
            jobId: 'ENG-2026-01',
            workDate: '2026-02-10',
            regularHoursHundredths: 4000,
            overtimeHoursHundredths: 500,
            ptoHoursHundredths: 0,
            hourlyRateCents: 10_000n,
          },
        ],
        approvedInvoices: [
          {
            invoiceNumber: 'INV-1001',
            invoiceDate: '2026-02-15',
            clientName: 'Gulf Island LLC',
            jobId: 'ENG-2026-01',
            amountCents: 1_000_000n,
            wipReliefCents: 400_000n,
          },
        ],
      };

      const res = importTimeBillingHandoff(store, handoff);
      // 40h * $100 = $4,000 + 5h * $100 * 1.5 = $750 -> $4,750 (475_000n)
      assert.equal(res.totalDirectLaborCents, 475_000n);
      // 25% burden on 475_000 = 118_750n
      assert.equal(res.totalLaborBurdenCents, 118_750n);
      assert.equal(res.totalBilledRevenueCents, 1_000_000n);
      assert.equal(res.totalWipReliefCents, 400_000n);
      assert.equal(res.stagedPayrollHours.length, 1);
      assert.equal(res.jeProposals.length, 1);
      assert.equal(res.jeProposals[0]!.balanced, true);
      assert.equal(res.jeProposals[0]!.lines.length, 4);

      const report = store.getJobRealization('ENG-2026-01');
      assert.equal(report.totalCostCents, 475_000n + 118_750n + 50_000n);
      assert.equal(report.wipBalanceCents, report.totalCostCents - 400_000n);
      assert.equal(report.grossMarginCents, 1_000_000n - report.totalCostCents);
      assert.ok(report.realizationBps > 15_000);

      const portfolio = store.getPortfolioRealization();
      assert.equal(portfolio.jobCount, 1);
      assert.equal(portfolio.totalBilledRevenueCents, 1_000_000n);

      // FM-024: Duplicate replay MUST be rejected
      assert.throws(() => importTimeBillingHandoff(store, handoff), /already imported/i);
      assert.equal(store.getJobRealization('ENG-2026-01').totalCostCents, report.totalCostCents);
    } finally {
      store.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('rolls back atomically on unknown jobId and rejects hostile/symlink inputs (FM-014, FM-023, FM-031)', () => {
    const dir = mkdtempSync(join(tmpdir(), 'sa-costing-red-'));
    const booksPath = join(dir, 'books.sqlite');
    const store = CostingStore.open(booksPath);
    try {
      store.upsertJob({ jobId: 'J1', name: 'Job 1', laborBurdenBps: 0 });
      assert.throws(
        () =>
          importTimeBillingHandoff(store, {
            schema: 'sovereign.time-billing.v1',
            handoffId: 'tb-partial',
            generatedAt: '2026-02-20T00:00:00Z',
            approvedHours: [
              {
                employeeId: 'e1',
                employeeName: 'Staff',
                jobId: 'J1',
                workDate: '2026-02-19',
                regularHoursHundredths: 800,
                overtimeHoursHundredths: 0,
                ptoHoursHundredths: 0,
                hourlyRateCents: 5000,
              },
            ],
            approvedInvoices: [
              {
                invoiceNumber: 'INV-BAD',
                invoiceDate: '2026-02-20',
                clientName: 'Client',
                jobId: 'MISSING-JOB',
                amountCents: 10000,
                wipReliefCents: 0,
              },
            ],
          }),
        /unknown jobId/i,
      );
      // Confirm J1 was rolled back cleanly (0 cost)
      assert.equal(store.getJobRealization('J1').totalCostCents, 0n);

      // FM-014 prototype pollution rejection
      const polluted = JSON.parse('{"schema":"sovereign.time-billing.v1","__proto__":{"polluted":true}}') as unknown;
      assert.throws(() => parseTimeBillingHandoff(polluted), /Forbidden key/);

      // Schema / empty / non-integer cents rejections
      assert.throws(() => parseTimeBillingHandoff({ schema: 'wrong' }), /Expected schema/);
      assert.throws(
        () =>
          parseTimeBillingHandoff({
            schema: 'sovereign.time-billing.v1',
            handoffId: 'empty',
            generatedAt: '2026-01-01',
            approvedHours: [],
            approvedInvoices: [],
          }),
        /at least one/,
      );
      assert.throws(
        () =>
          parseTimeBillingHandoff({
            schema: 'sovereign.time-billing.v1',
            handoffId: 'bad-cents',
            generatedAt: '2026-01-01',
            approvedHours: [
              {
                employeeId: 'e1',
                employeeName: 'Staff',
                jobId: 'J1',
                workDate: '2026-01-01',
                regularHoursHundredths: 100,
                hourlyRateCents: 12.5,
              },
            ],
            approvedInvoices: [],
          }),
        /finite integer/,
      );
      assert.throws(() => store.getJobRealization('NOPE'), /Unknown jobId/);
      assert.throws(() => store.upsertJob({ jobId: 'J2', name: 'Bad', kind: 'bogus' as 'job' }), /Invalid job kind/);
    } finally {
      store.close();
    }

    // FM-031 symlink rejection on costing SQLite file
    const symBooks = join(dir, 'sym.sqlite');
    const target = join(dir, 'real.sqlite');
    writeFileSync(target, 'not-a-db', 'utf8');
    symlinkSync(target, costingStorePath(symBooks));
    assert.throws(() => CostingStore.open(symBooks), /symlink/i);
    rmSync(dir, { recursive: true, force: true });
  });
});
