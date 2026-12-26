import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { main } from '../../src/cli/main.ts';
import { Books } from '../../src/core/books.ts';
import { CostingStore } from '../../src/costing/index.ts';
import { startSaUiServer } from '../../src/ui/server.ts';

async function runCli(argv: string[]): Promise<{ code: number; out: string; err: string }> {
  let out = '';
  let err = '';
  const code = await main(argv, {
    out: (s) => { out += s; },
    err: (s) => { err += s; },
    interactive: false,
    prompt: () => Promise.resolve(''),
  });
  return { code, out, err };
}

function seedBooks(booksPath: string): void {
  const books = Books.create(booksPath, { name: 'Schedules Costing LLC' });
  books.addActor({ handle: 'owner', kind: 'human', displayName: 'Owner' });
  books.addAccount({ number: '1000', name: 'Cash', class: 'A' }, 'owner');
  books.addAccount({ number: '4000', name: 'Revenue', class: 'R' }, 'owner');
  books.close();
}

describe('Tranche 4A CLI & sa ui integration (Schedules & Costing)', () => {
  it('runs all 6 CLI commands and rejects symlinked input files (FM-031)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'sa-t4a-cli-'));
    const booksPath = join(dir, 'books.sqlite');
    try {
      seedBooks(booksPath);

      const re = await runCli([
        'schedule-re', '--books', booksPath,
        '--prior-year', '2025', '--year', '2026',
        '--prior-re', '1000000', '--net-income', '250000',
        '--distributions', '50000', '--current-re', '1200000', '--json',
      ]);
      assert.equal(re.code, 0);
      assert.equal((JSON.parse(re.out) as { tiedOut: boolean }).tiedOut, true);

      const csvPath = join(dir, 'payouts.csv');
      writeFileSync(
        csvPath,
        'id,payoutDate,grossCents,feeCents,refundCents,chargebackCents,netDepositCents\npo1,2026-03-01,100000,3000,0,0,97000\n',
        'utf8',
      );
      const merch = await runCli(['schedule-merchant', csvPath, '--books', booksPath, '--provider', 'stripe', '--json']);
      assert.equal(merch.code, 0);
      assert.equal((JSON.parse(merch.out) as { totalGrossCents: string }).totalGrossCents, '100000');

      const loan = await runCli([
        'schedule-loan', '--books', booksPath,
        '--name', 'Note', '--principal', '120000', '--rate-bps', '600',
        '--months', '12', '--start', '2026-01-01', '--json',
      ]);
      assert.equal(loan.code, 0);
      assert.equal((JSON.parse(loan.out) as { finalEndingBalanceCents: string }).finalEndingBalanceCents, '0');

      const scorp = await runCli([
        'schedule-scorp', '--books', booksPath,
        '--shareholder', 'Tyler', '--year', '2026',
        '--stock-basis', '500000', '--debt-basis', '0',
        '--income', '100000', '--distributions', '700000',
        '--nondeductible', '0', '--losses', '0', '--json',
      ]);
      assert.equal(scorp.code, 0);
      assert.equal((JSON.parse(scorp.out) as { capitalGainAlert: boolean }).capitalGainAlert, true);

      // Seed a job then import handoff via CLI
      const cs = CostingStore.open(booksPath);
      cs.upsertJob({ jobId: 'J-CLI', name: 'CLI Job', laborBurdenBps: 2000 });
      cs.close();

      const handoffPath = join(dir, 'tb.json');
      writeFileSync(
        handoffPath,
        JSON.stringify({
          schema: 'sovereign.time-billing.v1',
          handoffId: 'cli-tb-1',
          generatedAt: '2026-03-01T00:00:00Z',
          approvedHours: [
            {
              employeeId: 'e1',
              employeeName: 'Staff',
              jobId: 'J-CLI',
              workDate: '2026-03-01',
              regularHoursHundredths: 1000,
              overtimeHoursHundredths: 0,
              ptoHoursHundredths: 0,
              hourlyRateCents: 10000,
            },
          ],
          approvedInvoices: [],
        }),
        'utf8',
      );
      const imp = await runCli(['import-time-billing', handoffPath, '--books', booksPath, '--json']);
      assert.equal(imp.code, 0);
      assert.equal((JSON.parse(imp.out) as { hoursImported: number }).hoursImported, 1);

      const sum = await runCli(['costing-summary', '--books', booksPath]);
      assert.equal(sum.code, 0);
      assert.match(sum.out, /J-CLI/);

      // Symlinked CSV rejected (FM-031)
      const symCsv = join(dir, 'sym.csv');
      symlinkSync(csvPath, symCsv);
      const symRes = await runCli(['schedule-merchant', symCsv, '--books', booksPath]);
      assert.notEqual(symRes.code, 0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('serves Schedules & Costing API routes, enforces CSRF & CSP, and renders cards by view density', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'sa-t4a-ui-'));
    const srv = await startSaUiServer({ dir, port: 0 });
    const base = srv.url;
    const csrfHeaders = { 'Content-Type': 'application/json', 'X-Sovereign-CSRF': srv.csrfToken };
    try {
      // No active books yet -> 400 on costing summary
      const noBooks = await fetch(`${base}/api/costing/summary`);
      assert.equal(noBooks.status, 400);

      // Initialize books via guided setup
      const setup = await fetch(`${base}/api/setup`, {
        method: 'POST',
        headers: csrfHeaders,
        body: JSON.stringify({ tier: 'firm', name: 'CPA Firm Books' }),
      });
      assert.equal(setup.status, 201);

      // CSRF protection check
      const noCsrf = await fetch(`${base}/api/schedules/run`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ kind: 'cogs' }),
      });
      assert.equal(noCsrf.status, 403);

      // GET /api/schedules/summary
      const schedSum = await fetch(`${base}/api/schedules/summary`);
      assert.equal(schedSum.status, 200);
      const schedBody = (await schedSum.json()) as { schedules: string[] };
      assert.equal(schedBody.schedules.length, 9);

      // Run all 9 schedule kinds via POST /api/schedules/run
      const cases: readonly { kind: string; params: Record<string, unknown> }[] = [
        { kind: 're-tieout', params: { priorEndingReCents: 1000, netIncomeCents: 500, distributionsCents: 100, currentEndingReCents: 1400 } },
        { kind: 'merchant-grossup', params: { provider: 'stripe', rows: [{ id: 'p1', payoutDate: '2026-01-01', grossCents: 10000, feeCents: 300, netDepositCents: 9700 }] } },
        { kind: 'scorp-basis', params: { shareholderName: 'A', beginningStockBasisCents: 1000, incomeIncreasesCents: 500 } },
        { kind: 'loan-amort', params: { principalCents: 12000, annualRateBps: 600, termMonths: 6 } },
        { kind: 'fixed-asset-disposal', params: { costCents: 10000, accumDeprCents: 4000, proceedsCents: 8000 } },
        { kind: 'lease', params: { monthlyPaymentCents: 10000, termMonths: 6, discountRateBps: 500 } },
        { kind: 'cogs', params: { beginningInventoryCents: 5000, purchasesCents: 10000, endingInventoryCents: 3000 } },
        { kind: 'nexus', params: { sales: [{ state: 'LA', revenueCents: 10000000, transactionCount: 10 }] } },
        { kind: 'form-8275', params: { positions: [{ id: 'P1', description: 'Test', taxImpactCents: 5000, authorityLevel: 'reasonable-basis' }] } },
      ];
      for (const tc of cases) {
        const r = await fetch(`${base}/api/schedules/run`, {
          method: 'POST',
          headers: csrfHeaders,
          body: JSON.stringify(tc),
        });
        assert.equal(r.status, 200, `schedule ${tc.kind} failed`);
      }

      const badKind = await fetch(`${base}/api/schedules/run`, {
        method: 'POST',
        headers: csrfHeaders,
        body: JSON.stringify({ kind: 'unknown-sched' }),
      });
      assert.equal(badKind.status, 400);

      // Costing job + sealed import + duplicate rejection
      const postJob = await fetch(`${base}/api/costing/job`, {
        method: 'POST',
        headers: csrfHeaders,
        body: JSON.stringify({ jobId: 'UI-JOB-1', name: 'UI Engagement', laborBurdenBps: 2500 }),
      });
      assert.equal(postJob.status, 201);

      const handoff = {
        schema: 'sovereign.time-billing.v1',
        handoffId: 'ui-tb-1',
        generatedAt: '2026-03-01T00:00:00Z',
        approvedHours: [],
        approvedInvoices: [
          {
            invoiceNumber: 'INV-UI-1',
            invoiceDate: '2026-03-01',
            clientName: 'Client A',
            jobId: 'UI-JOB-1',
            amountCents: 250000,
            wipReliefCents: 0,
          },
        ],
      };
      const imp1 = await fetch(`${base}/api/costing/import-time-billing`, {
        method: 'POST',
        headers: csrfHeaders,
        body: JSON.stringify({ handoff }),
      });
      assert.equal(imp1.status, 201);

      const imp2 = await fetch(`${base}/api/costing/import-time-billing`, {
        method: 'POST',
        headers: csrfHeaders,
        body: JSON.stringify({ handoff }),
      });
      assert.equal(imp2.status, 400);

      const costSum = await fetch(`${base}/api/costing/summary`);
      assert.equal(costSum.status, 200);
      const costBody = (await costSum.json()) as { summary: { jobCount: number } };
      assert.equal(costBody.summary.jobCount, 1);

      // Verify /reports (CPA) and /firm (Standard/CPA) HTML cards & strict CSP
      const repHtml = await (await fetch(`${base}/reports?density=cpa`)).text();
      assert.match(repHtml, /data-testid="cpa-schedules-card"/);
      assert.doesNotMatch(repHtml, /\s(?:style|onclick)=/i);

      const firmHtml = await (await fetch(`${base}/firm?density=standard`)).text();
      assert.match(firmHtml, /data-testid="job-costing-card"/);
      assert.doesNotMatch(firmHtml, /\s(?:style|onclick)=/i);

      const appJs = await (await fetch(`${base}/assets/app.js`)).text();
      assert.match(appJs, /run-schedule/);
      assert.match(appJs, /add-costing-job/);
    } finally {
      await srv.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
