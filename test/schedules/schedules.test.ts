import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  buildBalancedJe,
  computeAsc842LeaseSchedule,
  computeAssetDisposal,
  computeDepreciationSchedule,
  computeInventoryCogs,
  computeLoanAmortization,
  computeMerchantGrossUp,
  computeRetainedEarningsTieOut,
  computeScorpBasis,
  detectOwnerCommingling,
  evaluateForm8275Triggers,
  evaluateSalesTaxNexus,
  parseCentsInput,
  parseMerchantPayoutCsv,
  type NexusThreshold,
} from '../../src/schedules/index.ts';
import { addMonthsIso } from '../../src/schedules/validate.ts';

describe('Real-World CPA Schedules (src/schedules/)', () => {
  it('verifies Retained Earnings prior-return tie-out and flags exact penny discrepancy', () => {
    const tied = computeRetainedEarningsTieOut({
      priorReturnYear: 2025,
      currentYear: 2026,
      priorEndingReCents: 10_000_000n,
      netIncomeCents: 2_500_000n,
      distributionsCents: 500_000n,
      priorPeriodAdjCents: -100_000n,
      currentEndingReCents: 11_900_000n,
    });
    assert.equal(tied.tiedOut, true);
    assert.equal(tied.discrepancyCents, 0n);
    assert.equal(tied.adjustmentProposal, null);
    assert.equal(tied.workpaperLines.length, 7);

    const off = computeRetainedEarningsTieOut({
      priorReturnYear: 2025,
      currentYear: 2026,
      priorEndingReCents: 10_000_000n,
      netIncomeCents: 2_500_000n,
      distributionsCents: 500_000n,
      currentEndingReCents: 12_000_001n,
      reAccount: '3200',
      suspenseAccount: '3299',
    });
    assert.equal(off.tiedOut, false);
    assert.equal(off.discrepancyCents, 1n);
    assert.ok(off.adjustmentProposal !== null);
    assert.equal(off.adjustmentProposal.balanced, true);
    assert.equal(
      off.adjustmentProposal.lines.reduce((acc, l) => acc + l.amountCents, 0n),
      0n,
    );
  });

  it('grosses up merchant payouts, parses CSV, and rejects unbalanced rows', () => {
    const csv = [
      'id,payoutDate,grossCents,feeCents,refundCents,chargebackCents,netDepositCents',
      'po_1,2026-03-01,100000,3200,5000,0,91800',
      'po_2,2026-03-02,50000,1500,0,2500,46000',
    ].join('\n');
    const rows = parseMerchantPayoutCsv(csv);
    const res = computeMerchantGrossUp({ provider: 'stripe', rows });
    assert.equal(res.rowCount, 2);
    assert.equal(res.totalGrossCents, 150_000n);
    assert.equal(res.totalFeeCents, 4_700n);
    assert.equal(res.totalRefundCents, 5_000n);
    assert.equal(res.totalChargebackCents, 2_500n);
    assert.equal(res.totalNetDepositCents, 137_800n);
    assert.equal(res.proposals.length, 2);
    for (const p of res.proposals) {
      assert.equal(p.lines.reduce((s, l) => s + l.amountCents, 0n), 0n);
    }

    assert.throws(
      () =>
        computeMerchantGrossUp({
          provider: 'square',
          rows: [
            {
              id: 'bad_1',
              payoutDate: '2026-03-03',
              grossCents: 100_000n,
              feeCents: 3_000n,
              refundCents: 0n,
              chargebackCents: 0n,
              netDepositCents: 96_999n,
            },
          ],
        }),
      /out of balance/i,
    );
    assert.throws(() => computeMerchantGrossUp({ provider: 'shopify', rows: [] }), /at least one/);
    assert.throws(() => computeMerchantGrossUp({ provider: 'venmo' as 'other', rows }), /Unsupported/);
    assert.throws(() => parseMerchantPayoutCsv('only-header'), /header and at least one/);
    assert.throws(() => parseMerchantPayoutCsv('h1,h2\na,b'), /expected 7 columns/);
  });

  it('computes S-Corp §1367 basis ordering, debt restoration, excess-distribution gain, and commingling', () => {
    // Debt restoration + stock basis increase
    const restored = computeScorpBasis({
      shareholderName: 'Alice',
      taxYear: 2026,
      beginningStockBasisCents: 0n,
      beginningDebtBasisCents: 200_000n,
      beginningDebtFaceCents: 500_000n,
      incomeIncreasesCents: 400_000n,
      distributionsCents: 50_000n,
      nonDeductibleExpensesCents: 10_000n,
      lossesAndDeductionsCents: 40_000n,
    });
    // Net increase = 400k - 50k - 10k - 40k = 300k -> restores full 300k debt gap
    assert.equal(restored.debtBasisRestoredCents, 300_000n);
    assert.equal(restored.endingDebtBasisCents, 500_000n);
    assert.equal(restored.endingStockBasisCents, 0n);
    assert.equal(restored.capitalGainAlert, false);

    // Excess distribution capital gain + suspended loss carryforward (never below zero)
    const excess = computeScorpBasis({
      shareholderName: 'Bob',
      taxYear: 2026,
      beginningStockBasisCents: 100_000n,
      beginningDebtBasisCents: 50_000n,
      incomeIncreasesCents: 20_000n,
      distributionsCents: 200_000n,
      nonDeductibleExpensesCents: 10_000n,
      lossesAndDeductionsCents: 80_000n,
    });
    assert.equal(excess.endingStockBasisCents, 0n);
    assert.equal(excess.endingDebtBasisCents, 0n);
    assert.equal(excess.excessDistributionCapitalGainCents, 80_000n);
    assert.equal(excess.capitalGainAlert, true);
    assert.equal(excess.allowedLossCents, 40_000n);
    assert.equal(excess.suspendedLossCarryforwardCents, 40_000n);

    assert.throws(
      () =>
        computeScorpBasis({
          shareholderName: 'Bad',
          taxYear: 2026,
          beginningStockBasisCents: 0n,
          beginningDebtBasisCents: 500n,
          beginningDebtFaceCents: 400n,
          incomeIncreasesCents: 0n,
          distributionsCents: 0n,
          nonDeductibleExpensesCents: 0n,
          lossesAndDeductionsCents: 0n,
        }),
      /cannot exceed/,
    );

    const comm = detectOwnerCommingling([
      { id: '1', date: '2026-01-10', description: 'Venmo transfer to Tyler', amountCents: -25_000n, account: '1010' },
      { id: '2', date: '2026-01-11', description: 'Owner draw check', amountCents: -100_000n, account: '1010' },
      { id: '3', date: '2026-01-12', description: 'Supermarket grocery run', amountCents: 12_300n, account: '6900' },
      { id: '4', date: '2026-01-13', description: 'AWS cloud hosting invoice', amountCents: -50_000n, account: '6200' },
    ]);
    assert.equal(comm.flags.length, 3);
    assert.equal(comm.totalFlaggedCents, 137_300n);
  });

  it('computes loan amortization for 0% and positive rates with final-penny absorption', () => {
    const zeroRate = computeLoanAmortization({
      loanName: 'Zero Pct Loan',
      principalCents: 100_000n,
      annualRateBps: 0,
      termMonths: 3,
      startDate: '2026-01-31',
    });
    assert.equal(zeroRate.totalInterestCents, 0n);
    assert.equal(zeroRate.schedule[2]!.endingBalanceCents, 0n);
    assert.equal(
      zeroRate.schedule.reduce((s, r) => s + r.principalCents, 0n),
      100_000n,
    );
    assert.equal(zeroRate.schedule[1]!.paymentDate, '2026-02-28');

    const standard = computeLoanAmortization({
      loanName: 'Equipment Note',
      principalCents: 1_200_000n,
      annualRateBps: 650,
      termMonths: 12,
      startDate: '2026-01-01',
      escrowCents: 15_000n,
    });
    assert.equal(standard.schedule[11]!.endingBalanceCents, 0n);
    assert.equal(
      standard.schedule.reduce((s, r) => s + r.principalCents, 0n),
      1_200_000n,
    );
    for (const r of standard.schedule) {
      assert.equal(r.principalCents + r.interestCents + r.escrowCents, r.paymentCents);
    }
    assert.equal(standard.firstPaymentJe.balanced, true);

    assert.throws(
      () =>
        computeLoanAmortization({
          loanName: 'Neg Amort',
          principalCents: 10_000_000n,
          annualRateBps: 1200,
          termMonths: 12,
          startDate: '2026-01-01',
          paymentOverrideCents: 50_000n,
        }),
      /negative amortization/i,
    );
  });

  it('computes SL & MACRS depreciation and disposal gain/loss with §1245 recapture & over-depr guard', () => {
    const sl = computeDepreciationSchedule({
      assetId: 'FA-1',
      name: 'Server',
      placedInServiceYear: 2026,
      costCents: 100_000n,
      salvageCents: 10_000n,
      usefulLifeYears: 3,
      method: 'straight-line',
    });
    assert.equal(sl.reduce((s, r) => s + r.depreciationCents, 0n), 90_000n);
    assert.equal(sl[2]!.endingBookValueCents, 10_000n);

    const m5 = computeDepreciationSchedule({
      assetId: 'FA-2',
      name: 'Laptop',
      placedInServiceYear: 2026,
      costCents: 250_000n,
      usefulLifeYears: 5,
      method: 'macrs-5yr',
    });
    assert.equal(m5.length, 6);
    assert.equal(m5[5]!.endingBookValueCents, 0n);

    const m7 = computeDepreciationSchedule({
      assetId: 'FA-3',
      name: 'Desk',
      placedInServiceYear: 2026,
      costCents: 300_000n,
      usefulLifeYears: 7,
      method: 'macrs-7yr',
    });
    assert.equal(m7.length, 8);
    assert.equal(m7[7]!.endingBookValueCents, 0n);

    const gain = computeAssetDisposal({
      assetId: 'FA-1',
      assetName: 'Truck',
      disposalDate: '2026-06-30',
      costCents: 1_000_000n,
      accumDeprCents: 400_000n,
      proceedsCents: 1_100_000n,
      isSection1245Property: true,
    });
    assert.equal(gain.adjustedBasisCents, 600_000n);
    assert.equal(gain.gainOrLossCents, 500_000n);
    assert.equal(gain.section1245RecaptureCents, 400_000n);
    assert.equal(gain.capitalGainCents, 100_000n);
    assert.equal(gain.section1245Flag, true);
    assert.equal(gain.disposalJe.balanced, true);

    const loss = computeAssetDisposal({
      assetId: 'FA-4',
      assetName: 'Printer',
      disposalDate: '2026-06-30',
      costCents: 200_000n,
      accumDeprCents: 50_000n,
      proceedsCents: 100_000n,
    });
    assert.equal(loss.gainOrLossCents, -50_000n);
    assert.equal(loss.section1245Flag, false);

    assert.throws(
      () =>
        computeAssetDisposal({
          assetId: 'FA-BAD',
          assetName: 'Over-depr',
          disposalDate: '2026-06-30',
          costCents: 100_000n,
          accumDeprCents: 100_001n,
          proceedsCents: 0n,
        }),
      /over-depreciated/i,
    );
    assert.throws(
      () =>
        computeDepreciationSchedule({
          assetId: 'FA-BAD2',
          name: 'Bad Salvage',
          placedInServiceYear: 2026,
          costCents: 100_000n,
          salvageCents: 200_000n,
          usefulLifeYears: 5,
          method: 'straight-line',
        }),
      /cannot exceed/,
    );
  });

  it('computes ASC 842 operating/finance lease schedules and periodic/FIFO/weighted-avg COGS', () => {
    const op = computeAsc842LeaseSchedule({
      leaseName: 'Office',
      classification: 'operating',
      monthlyPaymentCents: 200_000n,
      termMonths: 12,
      discountRateBps: 600,
      startDate: '2026-01-01',
      initialDirectCostsCents: 50_000n,
    });
    assert.equal(op.schedule[11]!.endingLiabilityCents, 0n);
    assert.equal(op.schedule[11]!.endingRouAssetCents, 0n);

    const fin = computeAsc842LeaseSchedule({
      leaseName: 'Forklift',
      classification: 'finance',
      monthlyPaymentCents: 100_000n,
      termMonths: 6,
      discountRateBps: 0,
      startDate: '2026-01-01',
    });
    assert.equal(fin.initialLiabilityCents, 600_000n);
    assert.equal(fin.schedule[5]!.endingLiabilityCents, 0n);
    assert.equal(fin.schedule[5]!.endingRouAssetCents, 0n);

    const periodic = computeInventoryCogs({
      method: 'periodic',
      beginningInventoryCents: 500_000n,
      purchasesCents: 1_200_000n,
      endingInventoryCents: 400_000n,
    });
    assert.equal(periodic.cogsCents, 1_300_000n);
    assert.equal(periodic.tiedOut, true);

    const layers = [
      { date: '2026-01-01', units: 10, unitCostCents: 1000n },
      { date: '2026-02-01', units: 10, unitCostCents: 2000n },
    ];
    const fifo = computeInventoryCogs({ method: 'fifo', layers, unitsSold: 15 });
    assert.equal(fifo.cogsCents, 20_000n);
    assert.equal(fifo.endingInventoryCents, 10_000n);
    assert.equal(fifo.tiedOut, true);

    const wavg = computeInventoryCogs({ method: 'weighted-average', layers, unitsSold: 10 });
    assert.equal(wavg.cogsCents, 15_000n);
    assert.equal(wavg.tiedOut, true);

    assert.throws(
      () =>
        computeInventoryCogs({
          method: 'periodic',
          beginningInventoryCents: 100n,
          purchasesCents: 100n,
          endingInventoryCents: 300n,
        }),
      /cannot exceed/,
    );
    assert.throws(() => computeInventoryCogs({ method: 'fifo', layers: [], unitsSold: 1 }), /cannot be empty/);
    assert.throws(() => computeInventoryCogs({ method: 'fifo', layers, unitsSold: 25 }), /between 0 and 20/);
  });

  it('evaluates Sales-Tax Nexus (80% warning / 100% breach / OR vs AND) and Form 8275 triggers', () => {
    const custom = new Map<string, NexusThreshold>([
      ['WA', { state: 'WA', revenueThresholdCents: 10_000_000n, transactionThreshold: null, rule: 'or' }],
    ]);
    const nexus = evaluateSalesTaxNexus(
      [
        { state: 'LA', revenueCents: 5_000_000n, transactionCount: 50 },
        { state: 'FL', revenueCents: 8_500_000n, transactionCount: 10 },
        { state: 'IL', revenueCents: 1_000_000n, transactionCount: 200 },
        { state: 'NY', revenueCents: 60_000_000n, transactionCount: 50 },
        { state: 'NY', revenueCents: 60_000_000n, transactionCount: 120 },
        { state: 'NY', revenueCents: 45_000_000n, transactionCount: 85 },
        { state: 'WA', revenueCents: 10_000_000n, transactionCount: 5 },
        { state: 'CO', revenueCents: 2_000_000n, transactionCount: 170 },
      ],
      custom,
    );
    assert.equal(nexus[0]!.status, 'ok');
    assert.equal(nexus[1]!.status, 'warning');
    assert.equal(nexus[2]!.status, 'breached');
    assert.equal(nexus[3]!.status, 'ok');
    assert.equal(nexus[4]!.status, 'breached');
    assert.equal(nexus[5]!.status, 'warning');
    assert.equal(nexus[6]!.status, 'breached');
    assert.equal(nexus[7]!.status, 'warning');

    const f8275 = evaluateForm8275Triggers([
      { id: 'P1', description: 'Standard §179', taxImpactCents: 500_000n, authorityLevel: 'substantial-authority' },
      { id: 'P2', description: 'Aggressive R&D split', taxImpactCents: 1_200_000n, authorityLevel: 'reasonable-basis', novelPosition: true },
      { id: 'P3', description: 'Contrary to reg', taxImpactCents: 300_000n, authorityLevel: 'substantial-authority', contraryToRegulation: true },
      { id: 'P4', description: 'Unsubstantiated claim', taxImpactCents: 900_000n, authorityLevel: 'below-reasonable-basis' },
    ]);
    assert.equal(f8275[0]!.requiresForm8275, false);
    assert.equal(f8275[0]!.cpaReviewRequired, false);
    assert.equal(f8275[1]!.requiresForm8275, true);
    assert.equal(f8275[1]!.reasons.length, 2);
    assert.equal(f8275[2]!.requiresForm8275, true);
    assert.equal(f8275[3]!.disallowedWithoutHigherAuthority, true);
    assert.equal(f8275[3]!.cpaReviewRequired, true);
  });

  it('enforces FM-023/FM-029 validators and JE balance checks', () => {
    assert.equal(parseCentsInput(100n, 'x'), 100n);
    assert.equal(parseCentsInput(100, 'x'), 100n);
    assert.equal(parseCentsInput('-250', 'x'), -250n);
    assert.throws(() => parseCentsInput(12.34, 'x'), /finite integer/);
    assert.throws(() => parseCentsInput(Number.NaN, 'x'), /finite integer/);
    assert.throws(() => parseCentsInput(Number.POSITIVE_INFINITY, 'x'), /finite integer/);
    assert.throws(() => parseCentsInput('12.34', 'x'), /integer cent/);
    assert.equal(addMonthsIso('2026-01-31', 1), '2026-02-28');
    assert.throws(() => buildBalancedJe('One line', '2026-01-01', [{ account: '1000', amountCents: 100n }]), /at least two/);
    assert.throws(
      () =>
        buildBalancedJe('Unbalanced', '2026-01-01', [
          { account: '1000', amountCents: 100n },
          { account: '2000', amountCents: -99n },
        ]),
      /out of balance/,
    );
  });
});
