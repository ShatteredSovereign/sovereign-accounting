import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';
import {
  FORM_1099_MISC_BOX10_THRESHOLD_CENTS,
  FORM_1099_THRESHOLD_CENTS_TY2025,
  FORM_1099_THRESHOLD_CENTS_TY2026,
  evaluate1099Compliance,
  form1099MiscBox10ThresholdCents,
  form1099MiscGeneralThresholdCents,
  form1099NecThresholdCents,
  meets1099Threshold,
  rollup1099Vendors,
} from '../src/core/index.ts';
import { form1099NecThresholdCents as payrollNecThreshold } from '../src/payroll/tax-tables.ts';

describe('1099-NEC / 1099-MISC thresholds by tax year', () => {
  it('keeps TY 2025 and prior at $600.00 for NEC, MISC general, and MISC Box 10', () => {
    assert.equal(FORM_1099_THRESHOLD_CENTS_TY2025, 60_000n);
    assert.equal(form1099NecThresholdCents(2025), 60_000n);
    assert.equal(form1099NecThresholdCents(2024), 60_000n);
    assert.equal(form1099MiscGeneralThresholdCents(2025), 60_000n);
    assert.equal(form1099MiscBox10ThresholdCents(2025), 60_000n);
    assert.equal(payrollNecThreshold(2025), 60_000n);

    assert.equal(meets1099Threshold(59_999n, 2025, 'nec'), false);
    assert.equal(meets1099Threshold(60_000n, 2025, 'nec'), true);
    assert.equal(meets1099Threshold(59_999n, 2025, 'misc'), false);
    assert.equal(meets1099Threshold(60_000n, 2025, 'misc'), true);
    assert.equal(meets1099Threshold(59_999n, 2025, 'misc-box10'), false);
    assert.equal(meets1099Threshold(60_000n, 2025, 'misc-box10'), true);

    const vendors = [{ vendorId: 'V-1', name: 'Pat Lee', w9OnFile: true, entityType: 'individual' as const, exclude1099: false }];
    const under = evaluate1099Compliance(vendors, [{ vendorId: 'V-1', vendorName: 'Pat Lee', amountCents: 59_999n, reportableCategory: true }], form1099NecThresholdCents(2025));
    const at = evaluate1099Compliance(vendors, [{ vendorId: 'V-1', vendorName: 'Pat Lee', amountCents: 60_000n, reportableCategory: true }], form1099NecThresholdCents(2025));
    assert.equal(under[0]?.reportable1099, false);
    assert.equal(at[0]?.reportable1099, true);
    assert.equal(rollup1099Vendors([{ vendorId: 'V-1', vendorName: 'Pat Lee', amountCents: 60_000n, reportableCategory: true }], form1099NecThresholdCents(2025))[0]?.reportable1099, true);
  });

  it('raises TY 2026 NEC and MISC general to $2,000.00 while Box 10 stays at $600.00', () => {
    assert.equal(FORM_1099_THRESHOLD_CENTS_TY2026, 200_000n);
    assert.equal(FORM_1099_MISC_BOX10_THRESHOLD_CENTS, 60_000n);
    assert.equal(form1099NecThresholdCents(2026), 200_000n);
    assert.equal(form1099NecThresholdCents(2027), 200_000n);
    assert.equal(form1099MiscGeneralThresholdCents(2026), 200_000n);
    assert.equal(form1099MiscBox10ThresholdCents(2026), 60_000n);
    assert.equal(payrollNecThreshold(2026), 200_000n);

    assert.equal(meets1099Threshold(199_999n, 2026, 'nec'), false);
    assert.equal(meets1099Threshold(200_000n, 2026, 'nec'), true);
    assert.equal(meets1099Threshold(199_999n, 2026, 'misc'), false);
    assert.equal(meets1099Threshold(200_000n, 2026, 'misc'), true);
    assert.equal(meets1099Threshold(59_999n, 2026, 'misc-box10'), false);
    assert.equal(meets1099Threshold(60_000n, 2026, 'misc-box10'), true);
    assert.equal(meets1099Threshold(199_999n, 2026, 'misc-box10'), true);

    const vendors = [{ vendorId: 'V-1', name: 'Pat Lee', w9OnFile: true, entityType: 'individual' as const, exclude1099: false }];
    const under = evaluate1099Compliance(vendors, [{ vendorId: 'V-1', vendorName: 'Pat Lee', amountCents: 199_999n, reportableCategory: true }], form1099NecThresholdCents(2026));
    const at = evaluate1099Compliance(vendors, [{ vendorId: 'V-1', vendorName: 'Pat Lee', amountCents: 200_000n, reportableCategory: true }], form1099NecThresholdCents(2026));
    assert.equal(under[0]?.reportable1099, false);
    assert.equal(at[0]?.reportable1099, true);
  });

  it('rejects a non-integer tax year', () => {
    assert.throws(() => form1099NecThresholdCents(2026.5), /taxYear/);
    assert.throws(() => form1099MiscBox10ThresholdCents(1899), /taxYear/);
  });
});
