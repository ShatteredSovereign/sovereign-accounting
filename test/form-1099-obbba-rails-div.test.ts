import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';
import {
  classifyPaymentRail,
  evaluate1099DivAep,
  evaluate1099Filing,
  evaluate1099FromPayments,
  form1099NecThresholdCents,
  is1099kPaymentRail,
} from '../src/core/index.ts';

const TY2025_INCLUDED = [178_000n, 182_000n, 145_000n] as const;

describe('OBBBA year-aware 1099 thresholds, rails, MISC boxes, and DIV AE&P', () => {
  it('includes $1,780 / $1,820 / $1,450 in TY 2025 and omits them in TY 2026', () => {
    assert.equal(form1099NecThresholdCents(2025), 60_000n);
    assert.equal(form1099NecThresholdCents(2026), 200_000n);
    for (const amount of TY2025_INCLUDED) {
      const y2025 = evaluate1099Filing({
        taxYear: 2025, entityType: 'sole-prop', category: 'general_services', eligibleCents: amount, w9OnFile: true,
      });
      const y2026 = evaluate1099Filing({
        taxYear: 2026, entityType: 'sole-prop', category: 'general_services', eligibleCents: amount, w9OnFile: true,
      });
      assert.equal(y2025.reportable, true, `${amount.toString()} must be reportable in 2025`);
      assert.equal(y2026.reportable, false, `${amount.toString()} must be omitted in 2026`);
    }
    const at = evaluate1099Filing({
      taxYear: 2026, entityType: 'sole-prop', category: 'general_services', eligibleCents: 200_000n, w9OnFile: true,
    });
    assert.equal(at.reportable, true);
  });

  it('excludes PayPal Goods & Services, Stripe card, and Square from 1099-NEC totals', () => {
    assert.equal(classifyPaymentRail({ description: 'PAYPAL *GOODS SYNTHETIC VENDOR' }), 'paypal_goods_services');
    assert.equal(classifyPaymentRail({ description: 'STRIPE CARD CHARGE' }), 'stripe_card');
    assert.equal(classifyPaymentRail({ description: 'SQUARE INC SYNTHETIC' }), 'square');
    assert.equal(is1099kPaymentRail('paypal_goods_services'), true);
    assert.equal(is1099kPaymentRail('ach'), false);

    const mixed = evaluate1099FromPayments({
      taxYear: 2026,
      entityType: 'llc-single',
      category: 'general_services',
      w9OnFile: true,
      payments: [
        { amountCents: 210_000n, rail: 'ach' },
        { amountCents: 300_000n, description: 'PAYPAL *GOODS SYNTHETIC' },
        { amountCents: 50_000n, rail: 'stripe_card' },
        { amountCents: 40_000n, rail: 'square' },
        { amountCents: 25_000n, rail: 'check' },
      ],
    });
    assert.equal(mixed.eligibleCents, 235_000n);
    assert.equal(mixed.excluded6050wCardCents, 390_000n);
    assert.equal(mixed.reportable, true);
    assert.equal(mixed.reportedAmountCents, 235_000n);

    const cardOnly = evaluate1099FromPayments({
      taxYear: 2025,
      entityType: 'sole-prop',
      category: 'general_services',
      w9OnFile: true,
      payments: [
        { amountCents: 178_000n, description: 'PAYPAL G&S SYNTHETIC' },
        { amountCents: 90_000n, rail: 'credit_card' },
      ],
    });
    assert.equal(cardOnly.eligibleCents, 0n);
    assert.equal(cardOnly.reportable, false);
  });

  it('reports 1099-MISC Box 1 rents, Box 6 medical to a C-Corp/PC, and legal fees to a C-Corp', () => {
    const rent = evaluate1099Filing({
      taxYear: 2025, entityType: 'individual', category: 'rents', eligibleCents: 120_000n, w9OnFile: true,
    });
    assert.equal(rent.form, '1099-MISC');
    assert.equal(rent.box, '1');
    assert.equal(rent.reportable, true);

    const rentCorp = evaluate1099Filing({
      taxYear: 2026, entityType: 'c-corp', category: 'rents', eligibleCents: 500_000n, w9OnFile: true,
    });
    assert.equal(rentCorp.corpExemptApplied, true);
    assert.equal(rentCorp.reportable, false);

    const medicalPc = evaluate1099Filing({
      taxYear: 2026, entityType: 'c-corp', category: 'medical_health_care', eligibleCents: 220_000n, w9OnFile: true,
    });
    assert.equal(medicalPc.form, '1099-MISC');
    assert.equal(medicalPc.box, '6');
    assert.equal(medicalPc.corpExemptApplied, false);
    assert.equal(medicalPc.reportable, true);

    const legal = evaluate1099Filing({
      taxYear: 2026, entityType: 'c-corp', category: 'attorneys_fees', eligibleCents: 250_000n, w9OnFile: true,
    });
    assert.equal(legal.form, '1099-NEC');
    assert.equal(legal.corpExemptApplied, false);
    assert.equal(legal.reportable, true);
  });

  it('issues 1099-DIV Box 1a/1b when S-Corp distributions exceed AAA and come from C-Corp AE&P', () => {
    const withinAaa = evaluate1099DivAep({
      taxYear: 2026, distributionCents: 50_000n, aaaBalanceCents: 80_000n, accumulatedEpCents: 40_000n,
    });
    assert.equal(withinAaa.reportable, false);
    assert.equal(withinAaa.box1aCents, 0n);
    assert.equal(withinAaa.aaaDistributionCents, 50_000n);

    const aep = evaluate1099DivAep({
      taxYear: 2026,
      distributionCents: 150_000n,
      aaaBalanceCents: 80_000n,
      accumulatedEpCents: 90_000n,
      qualifiedDividendsCents: 20_000n,
    });
    assert.equal(aep.form, '1099-DIV');
    assert.equal(aep.aaaDistributionCents, 80_000n);
    assert.equal(aep.box1aCents, 70_000n);
    assert.equal(aep.box1bCents, 20_000n);
    assert.equal(aep.reportable, true);

    const underTen = evaluate1099DivAep({
      taxYear: 2025, distributionCents: 10_500n, aaaBalanceCents: 10_000n, accumulatedEpCents: 900n,
    });
    assert.equal(underTen.box1aCents, 500n);
    assert.equal(underTen.reportable, false);
  });

  it('rejects negative DIV inputs and unknown tax years', () => {
    assert.throws(
      () => evaluate1099DivAep({ taxYear: 2026, distributionCents: -1n, aaaBalanceCents: 0n, accumulatedEpCents: 0n }),
      /non-negative/,
    );
    assert.throws(
      () => evaluate1099FromPayments({
        taxYear: 1899, entityType: 'individual', category: 'rents', payments: [{ amountCents: 1n }],
      }),
      /taxYear/,
    );
  });
});
