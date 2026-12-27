import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';
import {
  evaluate1099Compliance,
  evaluate1099Filing,
  type Form1099FilingInput,
  type Form1099FilingResult,
} from '../src/core/index.ts';

interface GoldenVector {
  readonly id: string;
  readonly input: Form1099FilingInput;
  readonly expect: Partial<Form1099FilingResult> & {
    readonly reportable: boolean;
    readonly thresholdCents: bigint;
  };
}

const GOLDEN: readonly GoldenVector[] = [
  {
    id: 'S6-01',
    input: { taxYear: 2025, entityType: 'sole-prop', category: 'general_services', eligibleCents: 59_999n, w9OnFile: true },
    expect: { thresholdCents: 60_000n, reportable: false },
  },
  {
    id: 'S6-02',
    input: { taxYear: 2025, entityType: 'sole-prop', category: 'general_services', eligibleCents: 60_000n, w9OnFile: true },
    expect: { thresholdCents: 60_000n, reportable: true },
  },
  {
    id: 'S6-03',
    input: { taxYear: 2026, entityType: 'sole-prop', category: 'general_services', eligibleCents: 199_999n, w9OnFile: true },
    expect: { thresholdCents: 200_000n, reportable: false },
  },
  {
    id: 'S6-04',
    input: { taxYear: 2026, entityType: 'sole-prop', category: 'general_services', eligibleCents: 200_000n, w9OnFile: false },
    expect: { thresholdCents: 200_000n, reportable: true, missingW9Flag: true },
  },
  {
    id: 'S6-05',
    input: { taxYear: 2026, entityType: 'c-corp', category: 'general_services', eligibleCents: 500_000n, w9OnFile: true },
    expect: { thresholdCents: 200_000n, corpExemptApplied: true, reportable: false },
  },
  {
    id: 'S6-06',
    input: { taxYear: 2026, entityType: 's-corp', category: 'general_services', eligibleCents: 500_000n, w9OnFile: true },
    expect: { thresholdCents: 200_000n, corpExemptApplied: true, reportable: false },
  },
  {
    id: 'S6-07',
    input: { taxYear: 2026, entityType: 's-corp', category: 'attorneys_fees', eligibleCents: 250_000n, w9OnFile: true },
    expect: {
      form: '1099-NEC', box: '1a', thresholdCents: 200_000n, corpExemptApplied: false, reportable: true,
    },
  },
  {
    id: 'S6-08',
    input: { taxYear: 2026, entityType: 'c-corp', category: 'attorney_gross_proceeds', eligibleCents: 75_000n, w9OnFile: true },
    expect: {
      form: '1099-MISC', box: '10', thresholdCents: 60_000n, corpExemptApplied: false, reportable: true,
    },
  },
  {
    id: 'S6-09',
    input: { taxYear: 2026, entityType: 'c-corp', category: 'medical_health_care', eligibleCents: 220_000n, w9OnFile: true },
    expect: {
      form: '1099-MISC', box: '6', thresholdCents: 200_000n, corpExemptApplied: false, reportable: true,
    },
  },
  {
    id: 'S6-10',
    input: { taxYear: 2026, entityType: 'c-corp', category: 'medical_health_care', eligibleCents: 150_000n, w9OnFile: true },
    expect: {
      form: '1099-MISC', box: '6', thresholdCents: 200_000n, corpExemptApplied: false, reportable: false,
    },
  },
  {
    id: 'S6-11',
    input: {
      taxYear: 2026, entityType: 'llc-single', category: 'general_services',
      eligibleCents: 150_000n, excluded6050wCardCents: 300_000n, w9OnFile: true,
    },
    expect: { thresholdCents: 200_000n, reportable: false, reportedAmountCents: 0n },
  },
  {
    id: 'S6-12',
    input: {
      taxYear: 2026, entityType: 'llc-single', category: 'general_services',
      eligibleCents: 210_000n, excluded6050wCardCents: 300_000n, w9OnFile: true,
    },
    expect: { thresholdCents: 200_000n, reportable: true, reportedAmountCents: 210_000n },
  },
  {
    id: 'S6-13',
    input: { taxYear: 2026, entityType: 'sole-prop', category: 'general_services', eligibleCents: 300_000n, w9OnFile: false },
    expect: { thresholdCents: 200_000n, reportable: true, missingW9Flag: true, backupWithholdingCents: 72_000n },
  },
];

describe('Spec D Suite 6 golden vectors S6-01 through S6-13', () => {
  for (const vector of GOLDEN) {
    it(`${vector.id} matches the statutory 1099 classification`, () => {
      const got = evaluate1099Filing(vector.input);
      assert.equal(got.thresholdCents, vector.expect.thresholdCents, `${vector.id} threshold`);
      assert.equal(got.reportable, vector.expect.reportable, `${vector.id} reportable`);
      if (vector.expect.corpExemptApplied !== undefined) {
        assert.equal(got.corpExemptApplied, vector.expect.corpExemptApplied, `${vector.id} corpExemptApplied`);
      }
      if (vector.expect.missingW9Flag !== undefined) {
        assert.equal(got.missingW9Flag, vector.expect.missingW9Flag, `${vector.id} missingW9Flag`);
      }
      if (vector.expect.form !== undefined) assert.equal(got.form, vector.expect.form, `${vector.id} form`);
      if (vector.expect.box !== undefined) assert.equal(got.box, vector.expect.box, `${vector.id} box`);
      if (vector.expect.reportedAmountCents !== undefined) {
        assert.equal(got.reportedAmountCents, vector.expect.reportedAmountCents, `${vector.id} reportedAmount`);
      }
      if (vector.expect.backupWithholdingCents !== undefined) {
        assert.equal(got.backupWithholdingCents, vector.expect.backupWithholdingCents, `${vector.id} backup withholding`);
      }
    });
  }

  it('does not add §6050W card amounts into the eligible 1099 total', () => {
    const mixed = evaluate1099Filing({
      taxYear: 2026,
      entityType: 'llc-single',
      category: 'general_services',
      eligibleCents: 210_000n,
      excluded6050wCardCents: 300_000n,
      w9OnFile: true,
    });
    assert.equal(mixed.eligibleCents, 210_000n);
    assert.equal(mixed.excluded6050wCardCents, 300_000n);
    assert.equal(mixed.reportedAmountCents, 210_000n);
  });

  it('keeps §6050W card cents out of vendor 1099 totals used by compliance', () => {
    const vendors = [
      { vendorId: 'V-1', name: 'Pat Lee', w9OnFile: true, entityType: 'llc-single' as const, exclude1099: false },
    ];
    const under = evaluate1099Compliance(
      vendors,
      [{
        vendorId: 'V-1', vendorName: 'Pat Lee', amountCents: 150_000n, reportableCategory: true,
        excluded6050wCardCents: 300_000n,
      }],
      200_000n,
      2026,
    );
    const over = evaluate1099Compliance(
      vendors,
      [{
        vendorId: 'V-1', vendorName: 'Pat Lee', amountCents: 210_000n, reportableCategory: true,
        excluded6050wCardCents: 300_000n,
      }],
      200_000n,
      2026,
    );
    assert.equal(under[0]?.reportable1099, false);
    assert.equal(under[0]?.totalPaidCents, 150_000n);
    assert.equal(over[0]?.reportable1099, true);
    assert.equal(over[0]?.reportedAmountCents, 210_000n);
  });

  it('keeps C-Corp attorneys fees reportable through vendor compliance', () => {
    const rows = evaluate1099Compliance(
      [{ vendorId: 'V-A', name: 'Counsel LLP', w9OnFile: true, entityType: 'c-corp', exclude1099: false }],
      [{
        vendorId: 'V-A', vendorName: 'Counsel LLP', amountCents: 250_000n, reportableCategory: true,
        category: 'attorneys_fees',
      }],
      200_000n,
      2026,
    );
    assert.equal(rows[0]?.corpExemptApplied, false);
    assert.equal(rows[0]?.reportable1099, true);
  });

  it('rejects negative eligible or card amounts', () => {
    assert.throws(
      () => evaluate1099Filing({ taxYear: 2026, entityType: 'sole-prop', category: 'general_services', eligibleCents: -1n }),
      /non-negative/,
    );
    assert.throws(
      () => evaluate1099Filing({
        taxYear: 2026, entityType: 'sole-prop', category: 'general_services', eligibleCents: 1n, excluded6050wCardCents: -1n,
      }),
      /non-negative/,
    );
  });
});
