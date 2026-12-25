import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  buildProformaPackage,
  importProformaCsv,
  PROFORMA_SCHEMA_VERSION,
  rollforwardSaly,
  verifyProformaIntegrity,
} from '../src/firm/index.ts';

describe('Proforma / SALY (sovereign.proforma.v1) Import & Rollforward Engine', () => {
  it('builds, hashes, rolls forward SALY groupings/shells, and flags missing PY + unmapped CY accounts', () => {
    const pkg = buildProformaPackage({
      clientId: 'CLI-001',
      clientName: 'Synthetic Manufacturing LLC',
      tier: 'firm',
      priorYear: 2025,
      generatedAt: '2026-01-10T00:00:00Z',
      booksHeadHash: 'a'.repeat(64),
      accounts: [
        { account: '1000', name: 'Operating Cash', class: 'A', priorBalanceCents: 250_000n, fsGroup: 'Current Assets', taxLine: 'Form1065:ScheduleL:Cash', leadSheetRef: 'A-100' },
        { account: '4000', name: 'Product Revenue', class: 'R', priorBalanceCents: -900_000n, fsGroup: 'Revenue', taxLine: 'Form1065:Line1a', leadSheetRef: 'R-100' },
        { account: '6400', name: 'Legacy Equipment Lease', class: 'X', priorBalanceCents: 48_000n, fsGroup: 'Operating Expenses', taxLine: 'Form1065:Line13', leadSheetRef: 'E-200' },
      ],
      payerShells: [
        { id: 'PAY-1', kind: '1099-INT', payerName: 'First Synthetic Bank', tinLast4: '4321', priorAmountCents: 12_500n, expectedInCurrentYear: true },
        { id: 'PAY-2', kind: 'K-1', payerName: 'Holdings LP', tinLast4: '9876', priorAmountCents: 75_000n, expectedInCurrentYear: true },
      ],
      recurringAjeTemplates: [
        {
          id: 'AJE-DEPR',
          description: 'Annual depreciation accrual',
          lines: [
            { account: '6800', side: 'D', defaultMemo: 'Depreciation expense' },
            { account: '1700', side: 'C', defaultMemo: 'Accumulated depreciation' },
          ],
        },
      ],
      carryforwardSchedules: [
        { scheduleId: 'FA-01', kind: 'fixed-asset', description: 'CNC Mill basis', priorEndingCents: 420_000n },
      ],
      leadSheets: [{ ref: 'A-100', title: 'Cash and Cash Equivalents', accountNumbers: ['1000'] }],
    });

    assert.equal(pkg.schemaVersion, PROFORMA_SCHEMA_VERSION);
    assert.equal(verifyProformaIntegrity(pkg), true);
    assert.equal(verifyProformaIntegrity({ ...pkg, priorYear: 2024 }), false);

    const roll = rollforwardSaly(pkg, {
      currentYear: 2026,
      currentBalances: [
        { account: '1000', name: 'Operating Cash', class: 'A', balanceCents: 310_000n },
        { account: '4000', name: 'Product Revenue', class: 'R', balanceCents: -1_050_000n },
        { account: '6950', name: 'AI Compute Cloud', class: 'X', balanceCents: 18_000n },
      ],
      receivedPayerIds: ['PAY-1'],
    });

    assert.deepEqual(roll.missingPriorYearAccounts, ['6400']);
    assert.deepEqual(roll.unmappedCurrentYearAccounts, ['6950']);
    assert.deepEqual(roll.missingPayerShellIds, ['PAY-2']);
    assert.equal(roll.recurringAjeTemplates.length, 1);
    assert.equal(roll.carryforwardSchedules.length, 1);
    assert.equal(roll.leadSheets.length, 1);

    const cash = roll.rows.find((r) => r.account === '1000');
    assert.equal(cash?.varianceCents, 60_000n);
    assert.equal(cash?.fsGroup, 'Current Assets');
    assert.equal(cash?.status, 'carried');

    const newAcct = roll.rows.find((r) => r.account === '6950');
    assert.equal(newAcct?.status, 'unmapped-new-account');
    assert.equal(newAcct?.taxLine, null);

    // Fails closed on tampered proforma or wrong year
    assert.throws(() => rollforwardSaly({ ...pkg, clientId: 'TAMPERED' }, { currentYear: 2026, currentBalances: [], receivedPayerIds: [] }), /integrity digest failed/);
    assert.throws(() => rollforwardSaly(pkg, { currentYear: 2027, currentBalances: [], receivedPayerIds: [] }), /priorYear \+ 1/);
  });

  it('imports legacy incumbent ProSystem/UltraTax/QBO/Xero grouping CSV into sovereign.proforma.v1', () => {
    const legacyCsv = [
      'Account Number,Account Name,Class,PY Balance,FS Group,Tax Line,Lead Sheet',
      '1000,Checking Account,A,12500.50,Cash,ScheduleL:Line1,A-10',
      '4000,Consulting Revenue,R,-85000,Revenue,ScheduleC:Line1,R-10',
    ].join('\n');
    const imported = importProformaCsv(legacyCsv, {
      clientId: 'MIG-1',
      clientName: 'Migrated Firm Client',
      tier: 'business',
      priorYear: 2025,
      generatedAt: '2026-01-15T00:00:00Z',
      booksHeadHash: 'b'.repeat(64),
    });
    assert.equal(verifyProformaIntegrity(imported), true);
    assert.equal(imported.accounts.length, 2);
    assert.equal(imported.accounts[0]?.priorBalanceCents, '1250050');
    assert.equal(imported.accounts[0]?.leadSheetRef, 'A-10');
    assert.equal(imported.accounts[1]?.priorBalanceCents, '-8500000');

    // Fails closed on missing headers or invalid class
    assert.throws(() => importProformaCsv('OnlyHeader', { clientId: 'X', clientName: 'X', tier: 'personal', priorYear: 2025, generatedAt: '2026-01-01T00:00:00Z', booksHeadHash: '0'.repeat(64) }), /header row/);
    assert.throws(() => importProformaCsv('Foo,Bar\n1,2', { clientId: 'X', clientName: 'X', tier: 'personal', priorYear: 2025, generatedAt: '2026-01-01T00:00:00Z', booksHeadHash: '0'.repeat(64) }), /requires Account/);
    assert.throws(() => importProformaCsv('Account,Name,Class,Balance\n1000,Cash,Z,10.00', { clientId: 'X', clientName: 'X', tier: 'personal', priorYear: 2025, generatedAt: '2026-01-01T00:00:00Z', booksHeadHash: '0'.repeat(64) }), /valid account, name, or class/);
  });
});
