import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  buildStatementOfCashFlows,
  computeSubledgerAging,
  convertAccrualToCashBasis,
  evaluate1099Compliance,
} from '../src/core/index.ts';
import { MAX_OFX_BYTES, MAX_OFX_TRANSACTIONS, parseOfxStatement } from '../src/intake/index.ts';

describe('OFX / QFX / QBO bank & card statement parser', () => {
  const sampleOfx = [
    'OFXHEADER:100',
    'DATA:OFXSGML',
    '<OFX>',
    '<BANKMSGSRSV1><STMTTRNRS><STMTRS>',
    '<CURDEF>USD',
    '<BANKACCTFROM><ACCTID>CHK-1001<ACCTTYPE>CHECKING</BANKACCTFROM>',
    '<BANKTRANLIST>',
    '<STMTTRN>',
    '<TRNTYPE>DEBIT',
    '<DTPOSTED>20260305120000',
    '<TRNAMT>-125.50',
    '<FITID>FIT-001',
    '<NAME>Acme Office Supply',
    '<MEMO>Paper and toner',
    '</STMTTRN>',
    '<STMTTRN>',
    '<TRNTYPE>CREDIT',
    '<DTPOSTED>20260310',
    '<TRNAMT>2500',
    '<FITID>FIT-002',
    '<NAME>Client Wire\u200B Payment',
    '<MEMO>Invoice 104',
    '</STMTTRN>',
    '<STMTTRN>',
    '<TRNTYPE>DEBIT',
    '<DTPOSTED>20260305',
    '<TRNAMT>-125.50',
    '<FITID>FIT-001',
    '<NAME>Duplicate FITID row',
    '</STMTTRN>',
    '</BANKTRANLIST>',
    '<LEDGERBAL><BALAMT>8374.50<DTASOF>20260331</LEDGERBAL>',
    '</STMTRS></STMTTRNRS></BANKMSGSRSV1>',
    '</OFX>',
  ].join('\n');

  it('parses SGML OFX/QFX/QBO transactions, deduplicates FITIDs, scans untrusted text, and reads ledger balance', () => {
    assert.ok(MAX_OFX_BYTES > 0);
    assert.ok(MAX_OFX_TRANSACTIONS > 0);
    const stmt = parseOfxStatement(sampleOfx);
    assert.equal(stmt.accountId, 'CHK-1001');
    assert.equal(stmt.accountType, 'CHECKING');
    assert.equal(stmt.currency, 'USD');
    assert.equal(stmt.ledgerBalanceCents, 837_450n);
    assert.equal(stmt.ledgerBalanceDate, '2026-03-31');
    assert.equal(stmt.transactions.length, 2);
    assert.deepEqual(stmt.duplicateFitIds, ['FIT-001']);
    assert.equal(stmt.transactions[0]?.amountCents, -12_550n);
    assert.equal(stmt.transactions[0]?.date, '2026-03-05');
    assert.equal(stmt.transactions[1]?.amountCents, 250_000n);
    assert.ok(stmt.transactions[1]?.securityFlags.includes('zero_width'));
    assert.equal(stmt.transactions[1]?.name, 'Client Wire Payment');
  });

  it('fails closed on non-OFX input, unterminated blocks, missing required tags, invalid dates, and oversized payloads', () => {
    assert.throws(() => parseOfxStatement('not ofx at all'), /missing <OFX>/);
    assert.throws(() => parseOfxStatement('<OFX><STMTTRN><FITID>1</OFX>'), /unterminated <STMTTRN>/);
    assert.throws(() => parseOfxStatement('<OFX><STMTTRN><FITID>1</STMTTRN></OFX>'), /missing required/);
    assert.throws(
      () => parseOfxStatement('<OFX><STMTTRN><FITID>1<DTPOSTED>20260231<TRNAMT>10.00</STMTTRN></OFX>'),
      /calendar date|invalid/,
    );
    assert.throws(
      () => parseOfxStatement('<OFX><STMTTRN><FITID>1<DTPOSTED>BADDATE<TRNAMT>10.00</STMTTRN></OFX>'),
      /invalid OFX date/,
    );
    assert.throws(() => parseOfxStatement(new Uint8Array(MAX_OFX_BYTES + 1)), /byte limit/);
  });
});

describe('AR / AP subledgers, aging buckets, W-9 tracking, and 1099 exclusions', () => {
  it('computes exact-cent aging across all five buckets with conservation tie-out', () => {
    const ar = computeSubledgerAging(
      'ar',
      [
        { docId: 'INV-1', partyId: 'C-1', partyName: 'Alpha Co', issueDate: '2026-05-01', dueDate: '2026-06-15', totalCents: 100_000n, paidCents: 20_000n },
        { docId: 'INV-2', partyId: 'C-1', partyName: 'Alpha Co', issueDate: '2026-04-01', dueDate: '2026-05-15', totalCents: 50_000n, paidCents: 0n },
        { docId: 'INV-3', partyId: 'C-2', partyName: 'Beta LLC', issueDate: '2026-03-01', dueDate: '2026-04-15', totalCents: 30_000n, paidCents: 0n },
        { docId: 'INV-4', partyId: 'C-2', partyName: 'Beta LLC', issueDate: '2026-02-01', dueDate: '2026-03-15', totalCents: 20_000n, paidCents: 0n },
        { docId: 'INV-5', partyId: 'C-2', partyName: 'Beta LLC', issueDate: '2026-01-01', dueDate: '2026-02-01', totalCents: 10_000n, paidCents: 0n },
        { docId: 'INV-VOID', partyId: 'C-2', partyName: 'Beta LLC', issueDate: '2026-01-01', dueDate: '2026-02-01', totalCents: 99_999n, paidCents: 0n, voided: true },
      ],
      '2026-06-01',
    );
    assert.equal(ar.totals.currentCents, 80_000n);
    assert.equal(ar.totals.days1to30Cents, 50_000n);
    assert.equal(ar.totals.days31to60Cents, 30_000n);
    assert.equal(ar.totals.days61to90Cents, 20_000n);
    assert.equal(ar.totals.over90Cents, 10_000n);
    assert.equal(ar.totals.totalOpenCents, 190_000n);
    const sumBuckets =
      ar.totals.currentCents +
      ar.totals.days1to30Cents +
      ar.totals.days31to60Cents +
      ar.totals.days61to90Cents +
      ar.totals.over90Cents;
    assert.equal(sumBuckets, ar.totals.totalOpenCents);

    assert.throws(
      () =>
        computeSubledgerAging(
          'ap',
          [{ docId: 'BAD', partyId: 'V1', partyName: 'Bad', issueDate: '2026-01-01', dueDate: '2026-02-01', totalCents: 100n, paidCents: 200n }],
          '2026-06-01',
        ),
      /invalid total\/paid/,
    );
  });

  it('evaluates W-9 compliance and honors C-Corp/S-Corp and explicit 1099 exclusions', () => {
    const rows = evaluate1099Compliance(
      [
        { vendorId: 'V-1', name: 'Freelance Dev', w9OnFile: false, entityType: 'individual', exclude1099: false },
        { vendorId: 'V-2', name: 'Acme Corp', w9OnFile: false, entityType: 'c-corp', exclude1099: false },
        { vendorId: 'V-3', name: 'Card Paid LLC', w9OnFile: true, entityType: 'partnership', exclude1099: true, excludeReason: 'Paid via credit card (1099-K)' },
      ],
      [
        { vendorId: 'V-1', vendorName: 'Freelance Dev', amountCents: 75_000n, reportableCategory: true },
        { vendorId: 'V-2', vendorName: 'Acme Corp', amountCents: 200_000n, reportableCategory: true },
        { vendorId: 'V-3', vendorName: 'Card Paid LLC', amountCents: 120_000n, reportableCategory: true },
      ],
    );
    assert.equal(rows[0]?.reportable1099, true);
    assert.equal(rows[0]?.missingW9, true);
    assert.equal(rows[1]?.reportable1099, false);
    assert.equal(rows[1]?.excluded, true);
    assert.equal(rows[2]?.reportable1099, false);
    assert.equal(rows[2]?.excludeReason, 'Paid via credit card (1099-K)');

    assert.throws(() => evaluate1099Compliance([], [], 0n), /positive/);
    assert.throws(
      () => evaluate1099Compliance([], [{ vendorId: 'V-1', vendorName: 'X', amountCents: -1n, reportableCategory: true }]),
      /negative payment/,
    );
  });
});

describe('Statement of Cash Flows & Accrual-to-Cash-Basis toggle', () => {
  it('ties opening cash + operating + investing + financing to exact ending cash', () => {
    const cf = buildStatementOfCashFlows('FY 2026', 100_000n, [
      { description: 'Customer receipts', section: 'operating', amountCents: 250_000n },
      { description: 'Operating expenses', section: 'operating', amountCents: -120_000n },
      { description: 'Workstation purchase', section: 'investing', amountCents: -30_000n },
      { description: 'Owner distribution', section: 'financing', amountCents: -20_000n },
    ]);
    assert.equal(cf.operatingCents, 130_000n);
    assert.equal(cf.investingCents, -30_000n);
    assert.equal(cf.financingCents, -20_000n);
    assert.equal(cf.netCashChangeCents, 80_000n);
    assert.equal(cf.endingCashCents, 180_000n);
  });

  it('converts accrual revenue/expense to exact cash-basis net income', () => {
    const cash = convertAccrualToCashBasis({
      accrualRevenueCents: 500_000n,
      accrualExpenseCents: 200_000n,
      changeInArCents: 40_000n,
      changeInDeferredRevenueCents: 10_000n,
      changeInApCents: 15_000n,
      changeInAccruedExpensesCents: 5_000n,
    });
    assert.equal(cash.cashRevenueCents, 470_000n);
    assert.equal(cash.cashExpenseCents, 180_000n);
    assert.equal(cash.cashNetIncomeCents, 290_000n);
    assert.equal(cash.accrualNetIncomeCents, 300_000n);
    assert.equal(cash.totalTimingDeltaCents, -10_000n);
  });
});
