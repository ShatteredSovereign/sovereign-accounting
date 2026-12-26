import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  exportCpaAjeReturn,
  importClientBooksHandoff,
  importCpaAjeReturn,
  type ExchangeJournalEntry,
} from '../../src/exchange/index.ts';
import { ACCOUNTS, clientHandoffV010, clone, reseal, text } from './helpers.ts';

test('full round trip: v0.1.0 client -> v4.2.0 CPA (minor 7) -> v0.1.0 client with AJEs and Prior-Year Lock', () => {
  // 1. Client on v0.1.0 exports books at schema 1.0.
  const handoff = clientHandoffV010();
  assert.equal(handoff.schemaMajor, 1);
  assert.equal(handoff.schemaMinor, 0);
  const clientTbBefore = handoff.core.trialBalance;

  // 2. CPA on v4.2.0 imports the old client's books.
  const atCpa = importClientBooksHandoff(text(handoff));
  assert.deepEqual(atCpa.compatibilityWarnings, []);
  assert.equal(atCpa.journalEntries.length, 4);

  // 3. CPA posts balanced AJEs and a Prior-Year Hard Lock, then returns them in schemaMinor 0 core format.
  const ajeReturn = exportCpaAjeReturn({
    producerApp: 'sovereign-accounting',
    producerVersion: '4.2.0',
    exportedAt: '2026-02-01T09:30:00Z',
    fiscalYear: 2025,
    entityName: atCpa.envelope.entityName,
    accounts: ACCOUNTS,
    adjustingEntries: [
      { id: 'aje-dep-2025', date: '2025-12-31', memo: 'Depreciation', lines: [{ account: '6000', amountCents: 240000n }, { account: '1500', amountCents: -240000n }] },
      { id: 'aje-rent-accrual', date: '2025-12-31', memo: 'Accrue rent', lines: [{ account: '6100', amountCents: '50000' }, { account: '2000', amountCents: '-50000' }] },
    ],
    priorYearLock: { lockedThroughDate: '2025-12-31', lockedBy: 'cpa-partner', reason: 'FY2025 return filed' },
  });
  assert.equal(ajeReturn.schemaMinor, 0);
  assert.equal(ajeReturn.producerVersion, '4.2.0');
  assert.ok(ajeReturn.core.journalEntries.every((e) => e.source === 'cpa-aje'));

  // 4. Old client imports the CPA return together with its own entries.
  const back = importCpaAjeReturn(text(ajeReturn), { clientJournalEntries: atCpa.journalEntries });
  assert.equal(back.acceptedAjes.length, 2);
  assert.deepEqual(back.skippedDuplicateIds, []);
  assert.equal(back.priorYearLockApplied, true);
  assert.equal(back.priorYearLock?.lockedThroughDate, '2025-12-31');

  // Exact integer-cent trial balance: cash unchanged, equipment 1,200,000 - 240,000, expenses up by 290,000.
  const bal = new Map(back.resultingTrialBalance.rows.map((r) => [r.account, r.balanceCents]));
  assert.equal(bal.get('1500'), '960000');
  assert.equal(bal.get('6000'), '240000');
  assert.equal(bal.get('6100'), '300000');
  assert.equal(bal.get('2000'), '-300000');
  assert.equal(back.resultingTrialBalance.totalDebitCents, back.resultingTrialBalance.totalCreditCents);
  const before = new Map(clientTbBefore.rows.map((r) => [r.account, r.balanceCents]));
  assert.equal(before.get('1500'), '1200000');

  // 5. Re-importing the same return is idempotent.
  const again = importCpaAjeReturn(text(ajeReturn), { existingAjes: back.acceptedAjes, clientJournalEntries: atCpa.journalEntries, currentPriorYearLock: back.priorYearLock });
  assert.equal(again.acceptedAjes.length, 0);
  assert.deepEqual([...again.skippedDuplicateIds].sort(), ['aje-dep-2025', 'aje-rent-accrual']);
  assert.deepEqual(again.resultingTrialBalance.rows, back.resultingTrialBalance.rows);
});

test('future-minor compatibility: v0.1.0 reader ingests schemaMinor 42 with unknown fields and preserves extensions', () => {
  const future = clone(clientHandoffV010());
  future['schemaMinor'] = 42;
  future['producerVersion'] = '4.2.0';
  // Simulate a CPA release that adds unknown fields, including an extension.
  future['futureTopLevel'] = { addedIn: '4.2.0', flags: [1, 2, 3] };
  future['extensions'] = { 'org.infinitesystems.review': { tier: 'partner', ratio: 0.25 }, 'com.example.tags': ['a'] };
  const core = future['core'] as Record<string, unknown>;
  core['attachmentsManifest'] = [{ name: 'bank.pdf' }];
  const entries = core['journalEntries'] as Record<string, unknown>[];
  (entries[0] as Record<string, unknown>)['aiConfidenceBps'] = 9800;
  const result = importClientBooksHandoff(reseal(future));
  assert.equal(result.envelope.schemaMinor, 42);
  assert.equal(result.journalEntries.length, 4);
  assert.deepEqual(result.preserved['futureTopLevel'], { addedIn: '4.2.0', flags: [1, 2, 3] });
  assert.deepEqual(result.preserved['extensions'], { 'org.infinitesystems.review': { tier: 'partner', ratio: 0.25 }, 'com.example.tags': ['a'] });
  assert.deepEqual(result.preserved['core'], { attachmentsManifest: [{ name: 'bank.pdf' }] });
  assert.equal((result.journalEntries[0] as unknown as Record<string, unknown>)['aiConfidenceBps'], 9800);
  assert.ok(result.compatibilityWarnings.some((w) => w.includes('schemaMinor 42')));
  // Round-trip: re-serializing the imported envelope keeps the hash valid.
  const reread = importClientBooksHandoff(JSON.stringify(result.envelope));
  assert.equal(reread.envelope.integritySha256, result.envelope.integritySha256);
});

test('CPA return carrying future additive fields is accepted by the old client', () => {
  const ret = exportCpaAjeReturn({
    producerVersion: '4.2.0', exportedAt: '2026-02-01T00:00:00Z', fiscalYear: 2025, entityName: 'Example',
    accounts: ACCOUNTS,
    adjustingEntries: [{ id: 'a1', date: '2025-12-31', memo: 'x', lines: [{ account: '6000', amountCents: 1n }, { account: '1500', amountCents: -1n }] }],
  });
  const obj = clone(ret);
  obj['schemaMinor'] = 9;
  (obj['core'] as Record<string, unknown>)['reviewNotes'] = ['ok'];
  const imported = importCpaAjeReturn(reseal(obj));
  assert.equal(imported.acceptedAjes.length, 1);
  assert.ok(imported.compatibilityWarnings.length >= 1);
  const e: ExchangeJournalEntry | undefined = imported.acceptedAjes[0];
  assert.equal(e?.kind, 'adjusting');
});
