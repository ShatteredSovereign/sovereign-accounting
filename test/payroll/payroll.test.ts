import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { Books } from '../../src/core/books.ts';
import {
  buildForm1099NecWorksheet,
  buildForm940Worksheet,
  buildForm941Worksheet,
  buildPayStub,
  buildW2SummaryWorksheet,
  calculatePayLine,
  cappedTaxableWages,
  excessOverYtdThreshold,
  getPayrollTaxTable,
  mulBps,
  periodsPerYear,
  PayrollStore,
  payrollStorePath,
  postPayRunToBooks,
  renderPayStubHtml,
  renderPayStubMarkdown,
  WORKSHEET_DISCLAIMER,
  ZERO_YTD,
} from '../../src/payroll/index.ts';

function setupTempBooks(): { dir: string; booksPath: string; books: Books } {
  const dir = mkdtempSync(join(tmpdir(), 'sa-payroll-test-'));
  const booksPath = join(dir, 'books.sqlite');
  const books = Books.create(booksPath, { name: 'Payroll Test Co' });
  books.addActor({ handle: 'owner', kind: 'human', displayName: 'Owner' });
  return { dir, booksPath, books };
}

describe('Full Local Payroll (./payroll)', () => {
  it('enforces Social Security wage-base cap crossing mid-paycheck (2026 cap $184,500)', () => {
    const { dir, booksPath, books } = setupTempBooks();
    try {
      const store = PayrollStore.open(booksPath);
      try {
        const emp = store.upsertWorker({
          workerId: 'EMP-EXEC',
          name: 'Alex Executive',
          kind: 'w2',
          payType: 'salary',
          payRateCents: 24_000_000n, // $240,000/yr -> $20,000/mo
          payFrequency: 'monthly',
          filingStatus: 'single',
          stateTaxRateBps: 500,
          tinLast4: '4321',
        });

        // Simulate prior YTD of $180,000 ($18,000,000 cents) -> only $4,500 remaining under $184,500 cap
        const ytdNearCap = { ...ZERO_YTD, ssTaxableCents: 18_000_000n, medicareTaxableCents: 18_000_000n, futaTaxableCents: 700_000n, sutaTaxableCents: 700_000n };
        const crossing = calculatePayLine(emp, { workerId: emp.workerId }, ytdNearCap, 2026);
        assert.equal(crossing.grossPayCents, 2_000_000n);
        assert.equal(crossing.ssTaxableCents, 450_000n); // exactly $4,500
        assert.equal(crossing.ssEmployeeCents, 27_900n); // 6.2% of $4,500 = $279.00
        assert.equal(crossing.ssEmployerCents, 27_900n);
        assert.equal(crossing.futaTaxableCents, 0n);

        // Next paycheck: already at cap -> $0 SS tax, and crosses $200,000 Additional Medicare!
        const ytdAtCap = { ...ytdNearCap, ssTaxableCents: 18_450_000n, medicareTaxableCents: 19_500_000n };
        const addlCrossing = calculatePayLine(emp, { workerId: emp.workerId }, ytdAtCap, 2026);
        assert.equal(addlCrossing.ssTaxableCents, 0n);
        assert.equal(addlCrossing.ssEmployeeCents, 0n);
        // Prior Medicare YTD $195,000 + $20,000 = $215,000 -> $15,000 above $200,000 * 0.9% = $135.00
        assert.equal(addlCrossing.addlMedicareEmployeeCents, 13_500n);
        assert.equal(addlCrossing.medicareEmployeeCents, 29_000n); // 1.45% of $20,000
      } finally {
        store.close();
      }
    } finally {
      books.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('enforces FUTA $7,000 cap crossing mid-paycheck and 1.5x hourly overtime', () => {
    const { dir, booksPath, books } = setupTempBooks();
    try {
      const store = PayrollStore.open(booksPath);
      try {
        const emp = store.upsertWorker({
          workerId: 'EMP-HRLY',
          name: 'Jordan Hourly',
          kind: 'w2',
          payType: 'hourly',
          payRateCents: 5_000n, // $50/hr
          payFrequency: 'biweekly',
          filingStatus: 'married',
          preTaxDeductionCents: 20_000n,
          postTaxDeductionCents: 5_000n,
          extraWithholdingCents: 2_500n,
          sutaRateBps: 300,
          sutaWageBaseCents: 700_000n,
          tinLast4: '9876',
        });

        // 80 regular hrs ($4,000) + 10 OT hrs @ 1.5x ($750) + $250 bonus + $100 non-taxable reimbursement = $5,100
        const r1 = store.createPayRun({
          idempotencyKey: 'pr-2026-01',
          payDate: '2026-01-15',
          periodStart: '2026-01-01',
          periodEnd: '2026-01-14',
          taxYear: 2026,
          lines: [{ workerId: emp.workerId, regularHoursHundredths: 8000, overtimeHoursHundredths: 1000, bonusCents: 25_000n, reimbursementCents: 10_000n }],
        });
        assert.equal(r1.created, true);
        const l1 = r1.lines[0]!;
        assert.equal(l1.regularPayCents, 400_000n);
        assert.equal(l1.overtimePayCents, 75_000n);
        assert.equal(l1.grossPayCents, 510_000n);
        assert.equal(l1.futaTaxableCents, 500_000n); // reimbursement excluded from taxable wages
        assert.equal(l1.futaEmployerCents, 3_000n); // 0.6% of $5,000 = $30.00

        // Second paycheck: $5,000 taxable -> only $2,000 left under $7,000 FUTA cap!
        const r2 = store.createPayRun({
          idempotencyKey: 'pr-2026-02',
          payDate: '2026-01-29',
          periodStart: '2026-01-15',
          periodEnd: '2026-01-28',
          taxYear: 2026,
          lines: [{ workerId: emp.workerId, regularHoursHundredths: 10000 }],
        });
        const l2 = r2.lines[0]!;
        assert.equal(l2.futaTaxableCents, 200_000n); // exactly $2,000 remaining
        assert.equal(l2.futaEmployerCents, 1_200n); // $12.00

        // Third paycheck: $0 FUTA
        const r3 = store.createPayRun({
          idempotencyKey: 'pr-2026-03',
          payDate: '2026-02-12',
          periodStart: '2026-01-29',
          periodEnd: '2026-02-11',
          taxYear: 2026,
          lines: [{ workerId: emp.workerId, regularHoursHundredths: 8000 }],
        });
        assert.equal(r3.lines[0]!.futaTaxableCents, 0n);
        assert.equal(r3.lines[0]!.futaEmployerCents, 0n);

        // Idempotent duplicate pay-run check
        const dup = store.createPayRun({
          idempotencyKey: 'pr-2026-03',
          payDate: '2026-02-12',
          periodStart: '2026-01-29',
          periodEnd: '2026-02-11',
          taxYear: 2026,
          lines: [{ workerId: emp.workerId, regularHoursHundredths: 8000 }],
        });
        assert.equal(dup.created, false);
        assert.equal(dup.run.runId, r3.run.runId);
      } finally {
        store.close();
      }
    } finally {
      books.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('posts balanced double-entry JEs idempotently and produces pay stubs & 941/940/W-2/1099 worksheets', () => {
    const { dir, booksPath, books } = setupTempBooks();
    try {
      const store = PayrollStore.open(booksPath);
      try {
        store.upsertWorker({
          workerId: 'W2-1',
          name: 'Sam <Script> Smith',
          kind: 'w2',
          payType: 'salary',
          payRateCents: 10_400_000n,
          payFrequency: 'biweekly',
          filingStatus: 'head_of_household',
          stateTaxRateBps: 400,
          tinLast4: '1111',
        });
        store.upsertWorker({
          workerId: 'C-UNDER',
          name: 'Under Threshold LLC',
          kind: '1099',
          payType: 'flat',
          payRateCents: 199_999n, // $1,999.99 -> below TY 2026 $2,000
          w9OnFile: true,
          tinLast4: '2222',
        });
        store.upsertWorker({
          workerId: 'C-OVER',
          name: 'Over Threshold Consulting',
          kind: '1099',
          payType: 'flat',
          payRateCents: 200_000n, // exactly $2,000.00 -> meets TY 2026 threshold, missing W-9!
          w9OnFile: false,
          tinLast4: '3333',
        });

        const created = store.createPayRun({
          idempotencyKey: 'run-q1-2026',
          payDate: '2026-03-15',
          periodStart: '2026-03-01',
          periodEnd: '2026-03-14',
          taxYear: 2026,
          lines: [{ workerId: 'W2-1' }, { workerId: 'C-UNDER' }, { workerId: 'C-OVER' }],
        });

        const post1 = postPayRunToBooks(store, books, created.run.runId, 'owner');
        assert.equal(post1.alreadyPosted, false);
        assert.equal(post1.je.balanced, true);
        const tb = books.trialBalance();
        assert.equal(tb.balanced, true);
        assert.ok(tb.totalDebitCents > 0n);

        // Second post is idempotent (no duplicate entry)
        const post2 = postPayRunToBooks(store, books, created.run.runId, 'owner');
        assert.equal(post2.alreadyPosted, true);
        assert.equal(post2.entryNumber, post1.entryNumber);

        // Pay stubs (HTML XSS-escaped + Markdown)
        const stub = buildPayStub(store, created.run.runId, 'W2-1');
        const html = renderPayStubHtml(stub);
        assert.ok(html.includes('&lt;Script&gt;'));
        assert.ok(!html.includes('<Script>'));
        assert.ok(html.includes('***-**-1111'));
        const md = renderPayStubMarkdown(stub);
        assert.ok(md.includes('Pay Stub'));
        assert.ok(md.includes(WORKSHEET_DISCLAIMER));

        // Worksheets
        const f941 = buildForm941Worksheet(store, 2026, 1);
        assert.equal(f941.employeeCount, 1);
        assert.equal(f941.disclaimer, WORKSHEET_DISCLAIMER);
        assert.ok(f941.totalTaxesCents > 0n);

        const f940 = buildForm940Worksheet(store, 2026);
        assert.equal(f940.taxableFutaWagesCents, 400_000n);
        assert.equal(f940.futaTaxCents, 2_400n);

        const w2 = buildW2SummaryWorksheet(store, 2026);
        assert.equal(w2.employees.length, 1);
        assert.equal(w2.employees[0]!.tinLast4, '1111');

        const f1099 = buildForm1099NecWorksheet(store, 2026);
        assert.equal(f1099.contractors.length, 2);
        const under = f1099.contractors.find((c) => c.workerId === 'C-UNDER')!;
        const over = f1099.contractors.find((c) => c.workerId === 'C-OVER')!;
        assert.equal(under.meetsFilingThreshold, false);
        assert.equal(under.missingW9Warning, false);
        assert.equal(over.meetsFilingThreshold, true);
        assert.equal(over.missingW9Warning, true);
      } finally {
        store.close();
      }
    } finally {
      books.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('rejects full SSNs, negative net pay, invalid inputs, and symlinked payroll stores (FM-031)', () => {
    const { dir, booksPath, books } = setupTempBooks();
    try {
      assert.equal(cappedTaxableWages(100n, 50n, 100n), 0n);
      assert.equal(excessOverYtdThreshold(250n, 50n, 200n), 50n);

      const store = PayrollStore.open(booksPath);
      try {
        assert.throws(
          () => store.upsertWorker({ workerId: 'BAD', name: 'Bad', kind: 'w2', payType: 'salary', payRateCents: 100_000n, tinLast4: '123456789' }),
          /4 digits/,
        );
        const emp = store.upsertWorker({
          workerId: 'NEG',
          name: 'Neg Net',
          kind: 'w2',
          payType: 'salary',
          payRateCents: 12_000n, // $10/mo
          payFrequency: 'monthly',
          postTaxDeductionCents: 50_000n,
        });
        assert.throws(() => calculatePayLine(emp, { workerId: emp.workerId }, ZERO_YTD, 2025), /negative/);
      } finally {
        store.close();
      }

      // Symlink rejection test (FM-031)
      const symDir = mkdtempSync(join(tmpdir(), 'sa-pr-sym-'));
      try {
        const target = join(symDir, 'real.sqlite');
        writeFileSync(target, '');
        const fakeBooks = join(symDir, 'books.sqlite');
        symlinkSync(target, payrollStorePath(fakeBooks));
        assert.throws(() => PayrollStore.open(fakeBooks), /symlink/);
      } finally {
        rmSync(symDir, { recursive: true, force: true });
      }
    } finally {
      books.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
  it('covers tax-table overrides, 2025 brackets, all frequencies, and worksheet edge cases', () => {
    const { dir, booksPath, books } = setupTempBooks();
    try {
      const store = PayrollStore.open(booksPath);
      try {
        const w = store.upsertWorker({
          workerId: 'W-OVR',
          name: 'Override Emp',
          kind: 'w2',
          payType: 'salary',
          payRateCents: 26_000_000n,
          payFrequency: 'weekly',
          filingStatus: 'single',
        });
        const calc = calculatePayLine(w, { workerId: 'W-OVR' }, { ...ZERO_YTD, medicareTaxableCents: 19_900_000n }, {
          taxYear: 2025,
          override: {
            ssWageBaseCents: 17_610_000n,
            futaWageBaseCents: 700_000n,
            futaRateBps: 60n,
            addlMedicareThresholdCents: 20_000_000n,
          },
        });
        assert.equal(mulBps(0n, 100n), 0n);
        assert.equal(periodsPerYear('semimonthly'), 24);
        assert.throws(() => periodsPerYear('bad' as 'weekly'), /Unsupported pay frequency/);
        assert.throws(() => getPayrollTaxTable(2024 as 2025), /Unsupported payroll tax year/);
        assert.equal(store.getWorker('missing'), null);
        assert.equal(store.getPayRun('missing'), null);
        assert.throws(() => store.markRunPosted('missing', 1, 1), /not found/);
        // Update existing worker, list filters, flatAmountCents, hourly default 0 hours, and custom accountMap post
        const updated = store.upsertWorker({ ...w, name: 'Override Emp Updated', tinLast4: '' });
        assert.equal(updated.name, 'Override Emp Updated');
        assert.equal(store.listWorkers('w2').length, 1);
        assert.equal(store.listWorkers('1099').length, 0);
        const hrly0 = store.upsertWorker({ workerId: 'H0', name: 'Zero Hr', kind: 'w2', payType: 'hourly', payRateCents: 2000n });
        assert.equal(calculatePayLine(hrly0, { workerId: 'H0' }, ZERO_YTD, 2026).grossPayCents, 0n);
        const flatC = store.upsertWorker({ workerId: 'F1', name: 'Flat C', kind: '1099', payType: 'flat', payRateCents: 1000n });
        assert.equal(calculatePayLine(flatC, { workerId: 'F1', flatAmountCents: 2500n }, ZERO_YTD, 2026).grossPayCents, 2500n);
        assert.equal(cappedTaxableWages(0n, 0n, 100n), 0n);
        assert.equal(excessOverYtdThreshold(0n, 0n, 100n), 0n);

        assert.ok(calc.addlMedicareEmployeeCents > 0n);

        store.createPayRun({
          idempotencyKey: 'ovr-q2',
          payDate: '2025-05-15',
          periodStart: '2025-05-01',
          periodEnd: '2025-05-07',
          taxYear: 2025,
          lines: [{ workerId: 'W-OVR', bonusCents: 20_000_000n }],
        });
        assert.ok(store.listPayRuns().length >= 1);
        const runForPost = store.listPayRuns(2025)[0]!;
        const postedCustom = postPayRunToBooks(store, books, runForPost.runId, { actor: 'owner' });
        assert.equal(postedCustom.alreadyPosted, false);
        const q2 = buildForm941Worksheet(store, 2025, 2);
        assert.ok(q2.addlMedicareTaxCents > 0n);
        assert.ok(q2.taxableAddlMedicareWagesCents > 0n);
        assert.throws(() => buildForm941Worksheet(store, 2025, 5 as 1), /Quarter/);
        assert.throws(() => buildPayStub(store, 'no-such-run', 'W-OVR'), /not found/);
        assert.throws(() => buildPayStub(store, store.listPayRuns(2025)[0]!.runId, 'no-worker'), /not found/);
        assert.throws(() => postPayRunToBooks(store, books, 'no-such-run', 'owner'), /not found/);
        assert.throws(() => store.createPayRun({
          idempotencyKey: 'empty-lines',
          payDate: '2025-05-15',
          periodStart: '2025-05-01',
          periodEnd: '2025-05-07',
          taxYear: 2025,
          lines: [],
        }), /at least one/);
        assert.throws(() => store.createPayRun({
          idempotencyKey: 'dup-worker',
          payDate: '2025-05-15',
          periodStart: '2025-05-01',
          periodEnd: '2025-05-07',
          taxYear: 2025,
          lines: [{ workerId: 'W-OVR' }, { workerId: 'W-OVR' }],
        }), /Duplicate worker/);
      } finally {
        store.close();
      }
    } finally {
      books.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
