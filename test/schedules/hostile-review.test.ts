import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { main } from '../../src/cli/main.ts';
import { Books } from '../../src/core/books.ts';
import {
  CostingStore,
  importTimeBillingHandoff,
  parseTimeBillingHandoff,
} from '../../src/costing/index.ts';
import {
  computeAsc842LeaseSchedule,
  computeAssetDisposal,
  computeLoanAmortization,
  computeMerchantGrossUp,
  evaluateSalesTaxNexus,
} from '../../src/schedules/index.ts';
import { assertFiniteInt, assertIsoDate, assertNonEmptyStr, assertNonNegCents, assertPosCents } from '../../src/schedules/validate.ts';
import { renderCostingCard } from '../../src/ui/screens/costing-card.ts';
import { createWorkspaceSession } from '../../src/ui/workspace-state.ts';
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

describe('Tranche 4A Hostile-Review & Branch-Coverage Hardening', () => {
  it('covers schedule validators, custom account maps, early loan payoff, non-1245 disposal, and operating 0% lease', () => {
    assert.throws(() => assertNonNegCents(-1n, 'x'), /non-negative/);
    assert.throws(() => assertPosCents(0n, 'x'), /positive/);
    assert.throws(() => assertFiniteInt(Number.NaN, 'x', 0, 10), /finite integer/);
    assert.throws(() => assertFiniteInt(99, 'x', 0, 10), /between 0 and 10/);
    assert.throws(() => assertIsoDate('2026/01/01', 'd'), /YYYY-MM-DD/);
    assert.throws(() => assertNonEmptyStr('   ', 's'), /non-empty/);

    // Merchant with custom accounts & custom memo
    const m = computeMerchantGrossUp({
      provider: 'other',
      accounts: {
        clearingAccount: '1055',
        revenueAccount: '4005',
        feeAccount: '6155',
        refundAccount: '4095',
        chargebackAccount: '6165',
      },
      rows: [
        {
          id: 'm1',
          payoutDate: '2026-04-01',
          grossCents: 10_000n,
          feeCents: 500n,
          refundCents: 0n,
          chargebackCents: 0n,
          netDepositCents: 9_500n,
          memo: 'Custom merchant memo',
        },
      ],
    });
    assert.equal(m.proposals[0]!.memo, 'Custom merchant memo');

    // Loan with paymentOverrideCents causing early payoff + custom accounts
    const early = computeLoanAmortization({
      loanName: 'Fast Payoff',
      principalCents: 100_000n,
      annualRateBps: 600,
      termMonths: 6,
      startDate: '2026-01-01',
      paymentOverrideCents: 60_000n,
      accounts: {
        loanLiabilityAccount: '2501',
        interestExpenseAccount: '7101',
        escrowAccount: '1351',
        cashAccount: '1011',
      },
    });
    assert.equal(early.schedule[5]!.endingBalanceCents, 0n);

    // Non-1245 disposal with custom accounts
    const disp = computeAssetDisposal({
      assetId: 'LAND-1',
      assetName: 'Land Parcel',
      disposalDate: '2026-08-01',
      costCents: 500_000n,
      accumDeprCents: 0n,
      proceedsCents: 750_000n,
      isSection1245Property: false,
      accounts: { cashAccount: '1011', assetAccount: '1601', accumDeprAccount: '1691', gainLossAccount: '7901' },
    });
    assert.equal(disp.section1245Flag, false);
    assert.equal(disp.capitalGainCents, 250_000n);

    // 0% operating lease
    const opZero = computeAsc842LeaseSchedule({
      leaseName: 'Zero Operating',
      classification: 'operating',
      monthlyPaymentCents: 10_000n,
      termMonths: 3,
      discountRateBps: 0,
      startDate: '2026-01-01',
    });
    assert.equal(opZero.schedule[2]!.endingRouAssetCents, 0n);

    // Zero-threshold nexus edge
    const zMap = new Map([['ZZ', { state: 'ZZ', revenueThresholdCents: 0n, transactionThreshold: 0, rule: 'or' as const }]]);
    const zRes = evaluateSalesTaxNexus([{ state: 'ZZ', revenueCents: 0n, transactionCount: 0 }], zMap);
    assert.equal(zRes[0]!.status, 'ok');
  });

  it('covers costing store and time-billing-import error & custom-account branches', () => {
    const dir = mkdtempSync(join(tmpdir(), 'sa-t4a-hostile-cost-'));
    const booksPath = join(dir, 'books.sqlite');
    const store = CostingStore.open(booksPath);
    try {
      // Empty portfolio
      const empty = store.getPortfolioRealization();
      assert.equal(empty.jobCount, 0);
      assert.equal(empty.portfolioRealizationBps, 0);

      assert.throws(() => store.upsertJob({ jobId: 'J1', name: 'Bad', status: 'archived' as 'active' }), /Invalid job status/);
      assert.throws(() => store.recordCostEntry({ jobId: 'NOPE', entryDate: '2026-01-01', kind: 'labor', amountCents: 100n, memo: 'x' }), /Unknown jobId/);
      store.upsertJob({ jobId: 'J1', name: 'Job 1', laborBurdenBps: 0 });
      assert.throws(() => store.recordCostEntry({ jobId: 'J1', entryDate: '2026-01-01', kind: 'bogus' as 'labor', amountCents: 100n, memo: 'x' }), /Invalid cost entry kind/);

      assert.throws(() => parseTimeBillingHandoff(null), /JSON object/);
      assert.throws(() => parseTimeBillingHandoff({ schema: 'sovereign.time-billing.v1', handoffId: 'x', generatedAt: 'y', approvedHours: 'no', approvedInvoices: [] }), /must be arrays/);
      assert.throws(() => parseTimeBillingHandoff({ schema: 'sovereign.time-billing.v1', handoffId: 'x', generatedAt: 'y', approvedHours: [null], approvedInvoices: [] }), /must be an object/);
      assert.throws(() => parseTimeBillingHandoff({ schema: 'sovereign.time-billing.v1', handoffId: 'x', generatedAt: 'y', approvedHours: [], approvedInvoices: [null] }), /must be an object/);

      // Unknown jobId in approvedHours
      assert.throws(
        () =>
          importTimeBillingHandoff(store, {
            schema: 'sovereign.time-billing.v1',
            handoffId: 'tb-unk-h',
            generatedAt: '2026-03-01',
            approvedHours: [
              { employeeId: 'e1', employeeName: 'A', jobId: 'NO-JOB', workDate: '2026-03-01', regularHoursHundredths: 100, hourlyRateCents: 5000 },
            ],
            approvedInvoices: [],
          }),
        /unknown jobId/i,
      );

      // Custom OT multiplier and custom invoice accounts
      const res = importTimeBillingHandoff(store, {
        schema: 'sovereign.time-billing.v1',
        handoffId: 'tb-custom',
        generatedAt: '2026-03-01',
        approvedHours: [
          {
            employeeId: 'e1',
            employeeName: 'A',
            jobId: 'J1',
            workDate: '2026-03-01',
            regularHoursHundredths: 100,
            overtimeHoursHundredths: 100,
            ptoHoursHundredths: 100,
            hourlyRateCents: 10000,
            overtimeMultiplierBps: 20000,
          },
        ],
        approvedInvoices: [
          {
            invoiceNumber: 'INV-C1',
            invoiceDate: '2026-03-01',
            clientName: 'Cust',
            jobId: 'J1',
            amountCents: 50000,
            wipReliefCents: 10000,
            arAccount: '1201',
            revenueAccount: '4001',
            wipAccount: '1311',
            cogsAccount: '5101',
          },
        ],
      });
      assert.equal(res.totalDirectLaborCents, 40_000n);
      assert.equal(res.jeProposals[0]!.lines[0]!.account, '1201');
    } finally {
      store.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('covers CLI table-output formatters, missing options, and UI API error branches', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'sa-t4a-hostile-cli-'));
    const booksPath = join(dir, 'books.sqlite');
    const books = Books.create(booksPath, { name: 'Hostile CLI LLC' });
    books.close();

    try {
      // Table mode (non-JSON) for all CLI commands
      const reTbl = await runCli([
        'schedule-re', '--books', booksPath,
        '--prior-year', '2025', '--year', '2026',
        '--prior-re', '1000', '--net-income', '500', '--distributions', '100', '--current-re', '1400',
      ]);
      assert.equal(reTbl.code, 0);
      assert.match(reTbl.out, /Expected Ending/);

      const csvPath = join(dir, 'p.csv');
      writeFileSync(csvPath, 'id,d,g,f,r,c,n\np1,2026-01-01,1000,50,0,0,950\n', 'utf8');
      const mTbl = await runCli(['schedule-merchant', csvPath, '--books', booksPath]);
      assert.equal(mTbl.code, 0);

      const lTbl = await runCli([
        'schedule-loan', '--books', booksPath,
        '--name', 'L1', '--principal', '10000', '--rate-bps', '0', '--months', '2', '--start', '2026-01-01',
      ]);
      assert.equal(lTbl.code, 0);

      const sTbl = await runCli([
        'schedule-scorp', '--books', booksPath,
        '--shareholder', 'S', '--year', '2026', '--stock-basis', '1000', '--debt-basis', '0', '--debt-face', '0',
        '--income', '500', '--distributions', '0', '--nondeductible', '0', '--losses', '0',
      ]);
      assert.equal(sTbl.code, 0);

      const cs = CostingStore.open(booksPath);
      cs.upsertJob({ jobId: 'J-TBL', name: 'Table Job' });
      cs.close();
      const tbPath = join(dir, 'tb.json');
      writeFileSync(tbPath, JSON.stringify({
        schema: 'sovereign.time-billing.v1', handoffId: 'tbl-1', generatedAt: '2026-01-01',
        approvedHours: [],
        approvedInvoices: [{ invoiceNumber: 'I1', invoiceDate: '2026-01-01', clientName: 'C', jobId: 'J-TBL', amountCents: 1000, wipReliefCents: 0 }],
      }), 'utf8');
      const impTbl = await runCli(['import-time-billing', tbPath, '--books', booksPath]);
      assert.equal(impTbl.code, 0);

      const sumJson = await runCli(['costing-summary', '--books', booksPath, '--json']);
      assert.equal(sumJson.code, 0);

      // Missing required option -> exit 2
      const missOpt = await runCli(['schedule-re', '--books', booksPath]);
      assert.equal(missOpt.code, 2);

      // renderCostingCard with null activeBooksPath returns ''
      const emptySession = createWorkspaceSession(dir);
      emptySession.activeBooksPath = null;
      assert.equal(renderCostingCard(emptySession), '');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }

    // UI API error branches (no books on POST, invalid JSON, bad params)
    const uiDir = mkdtempSync(join(tmpdir(), 'sa-t4a-hostile-ui-'));
    const srv = await startSaUiServer({ dir: uiDir, port: 0 });
    const h = { 'Content-Type': 'application/json', 'X-Sovereign-CSRF': srv.csrfToken };
    try {
      assert.equal((await fetch(`${srv.url}/api/costing/job`, { method: 'POST', headers: h, body: '{}' })).status, 400);
      assert.equal((await fetch(`${srv.url}/api/costing/import-time-billing`, { method: 'POST', headers: h, body: '{}' })).status, 400);
      assert.equal((await fetch(`${srv.url}/api/schedules/run`, { method: 'POST', headers: h, body: '{bad-json' })).status, 400);
      assert.equal((await fetch(`${srv.url}/api/schedules/run`, { method: 'POST', headers: h, body: JSON.stringify({ kind: 're-tieout' }) })).status, 400);

      await fetch(`${srv.url}/api/setup`, { method: 'POST', headers: h, body: JSON.stringify({ tier: 'firm', name: 'Err Test' }) });
      assert.equal((await fetch(`${srv.url}/api/costing/job`, { method: 'POST', headers: h, body: '{bad-json' })).status, 400);
      assert.equal((await fetch(`${srv.url}/api/costing/job`, { method: 'POST', headers: h, body: JSON.stringify({ jobId: '' }) })).status, 400);
      assert.equal((await fetch(`${srv.url}/api/costing/import-time-billing`, { method: 'POST', headers: h, body: '{bad-json' })).status, 400);
      assert.equal((await fetch(`${srv.url}/api/costing/import-time-billing`, { method: 'POST', headers: h, body: JSON.stringify({ schema: 'bad' }) })).status, 400);
    } finally {
      await srv.close();
      rmSync(uiDir, { recursive: true, force: true });
    }
  });
});
