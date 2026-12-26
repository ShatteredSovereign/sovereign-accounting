import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  exportCpaAjeReturn,
  importClientBooksHandoff,
  importCpaAjeReturn,
} from '../../src/exchange/index.ts';
import { SaError } from '../../src/core/errors.ts';
import { ACCOUNTS, clientHandoffV010, clone, reseal, text } from './helpers.ts';

function assertRefuses(fn: () => unknown, pattern: RegExp): void {
  assert.throws(fn, (err: unknown) => err instanceof SaError && pattern.test(err.message), String(pattern));
}

function ajeReturnText(): string {
  return text(exportCpaAjeReturn({
    producerVersion: '4.2.0', exportedAt: '2026-02-01T00:00:00Z', fiscalYear: 2025, entityName: 'Example Widget Co. (SYNTHETIC)',
    accounts: ACCOUNTS,
    adjustingEntries: [
      { id: 'aje-1', date: '2025-12-31', memo: 'Depreciation', lines: [{ account: '6000', amountCents: 240000n }, { account: '1500', amountCents: -240000n }] },
    ],
    priorYearLock: { lockedThroughDate: '2025-12-31', lockedBy: 'cpa', reason: 'filed' },
  }));
}

test('tampered payload fails the SHA-256 integrity check', () => {
  assert.equal(typeof assertRefuses, 'function');
  const obj = clone(clientHandoffV010());
  const entries = (obj['core'] as Record<string, unknown>)['journalEntries'] as Record<string, unknown>[];
  const lines = (entries[0] as Record<string, unknown>)['lines'] as Record<string, unknown>[];
  (lines[0] as Record<string, unknown>)['amountCents'] = '5000001';
  (lines[1] as Record<string, unknown>)['amountCents'] = '-5000001';
  assertRefuses(() => importClientBooksHandoff(JSON.stringify(obj)), /integrity check failed/);
  const aje = JSON.parse(ajeReturnText()) as Record<string, unknown>;
  aje['entityName'] = 'Someone Else';
  assertRefuses(() => importCpaAjeReturn(JSON.stringify(aje)), /integrity check failed/);
});

test('unbalanced journal entries and AJEs are refused even when resealed', () => {
  assert.equal(typeof assertRefuses, 'function');
  const obj = clone(clientHandoffV010());
  const entries = (obj['core'] as Record<string, unknown>)['journalEntries'] as Record<string, unknown>[];
  const lines = (entries[1] as Record<string, unknown>)['lines'] as Record<string, unknown>[];
  (lines[1] as Record<string, unknown>)['amountCents'] = '-1199999';
  assertRefuses(() => importClientBooksHandoff(reseal(obj)), /unbalanced/);
  assert.throws(() => exportCpaAjeReturn({
    producerVersion: '4.2.0', exportedAt: '2026-02-01T00:00:00Z', fiscalYear: 2025, entityName: 'Example',
    accounts: ACCOUNTS,
    adjustingEntries: [{ id: 'bad', date: '2025-12-31', memo: 'bad', lines: [{ account: '6000', amountCents: 100n }, { account: '1500', amountCents: -99n }] }],
  }), /unbalanced/);
});

test('schemaMajor other than 1 is rejected with a clear compatibility error', () => {
  assert.equal(typeof assertRefuses, 'function');
  for (const major of [2, 0, '1', null]) {
    const obj = clone(clientHandoffV010());
    obj['schemaMajor'] = major;
    assertRefuses(() => importClientBooksHandoff(reseal(obj)), /incompatible exchange schemaMajor/);
  }
  const aje = JSON.parse(ajeReturnText()) as Record<string, unknown>;
  aje['schemaMajor'] = 2;
  assertRefuses(() => importCpaAjeReturn(reseal(aje)), /schemaMajor 1 only/);
});

test('prototype pollution keys are stripped and never pollute Object.prototype', () => {
  assert.equal(typeof assertRefuses, 'function');
  const raw = text(clientHandoffV010()).replace('"core": {', '"__proto__": { "polluted": true }, "constructor": { "prototype": { "polluted": true } }, "core": {');
  const result = importClientBooksHandoff(raw);
  assert.equal(({} as Record<string, unknown>)['polluted'], undefined);
  assert.equal(Object.getPrototypeOf(result.envelope), null);
  assert.equal(Object.hasOwn(result.envelope, '__proto__'), false);
  assert.equal(Object.hasOwn(result.envelope, 'constructor'), false);
  assert.ok(result.compatibilityWarnings.some((w) => w.includes('prototype-pollution')));
  const nested = text(clientHandoffV010()).replace('"extensions"', '"prototype": 1, "extensions"');
  assert.equal(Object.hasOwn(importClientBooksHandoff(nested).envelope, 'prototype'), false);
});

test('duplicate AJE import is idempotent, but a changed AJE with the same id is refused', () => {
  assert.equal(typeof assertRefuses, 'function');
  const first = importCpaAjeReturn(ajeReturnText());
  const second = importCpaAjeReturn(ajeReturnText(), { existingAjes: first.acceptedAjes });
  assert.deepEqual(second.acceptedAjes, []);
  assert.deepEqual(second.skippedDuplicateIds, ['aje-1']);
  const changed = first.acceptedAjes.map((e) => ({ ...e, memo: 'Different memo' }));
  assertRefuses(() => importCpaAjeReturn(ajeReturnText(), { existingAjes: changed }), /already imported with different content/);
});

test('wrong kind, malformed JSON, bad cents, unknown accounts and trial balance drift are refused', () => {
  assert.equal(typeof assertRefuses, 'function');
  assertRefuses(() => importCpaAjeReturn(text(clientHandoffV010())), /expected a 'cpa-aje-return'/);
  assertRefuses(() => importClientBooksHandoff(ajeReturnText()), /expected a 'client-books-handoff'/);
  assertRefuses(() => importClientBooksHandoff('{not json'), /not valid JSON/);
  assertRefuses(() => importClientBooksHandoff('[]'), /must be a JSON object/);
  assertRefuses(() => importClientBooksHandoff(42 as unknown as string), /must be JSON text/);
  const bad = clone(clientHandoffV010());
  const entries = (bad['core'] as Record<string, unknown>)['journalEntries'] as Record<string, unknown>[];
  ((entries[0] as Record<string, unknown>)['lines'] as Record<string, unknown>[])[0]!['amountCents'] = '12.50';
  assertRefuses(() => importClientBooksHandoff(reseal(bad)), /integer-cent string/);
  const unknown = clone(clientHandoffV010());
  const e2 = (unknown['core'] as Record<string, unknown>)['journalEntries'] as Record<string, unknown>[];
  ((e2[0] as Record<string, unknown>)['lines'] as Record<string, unknown>[])[0]!['account'] = '9999';
  assertRefuses(() => importClientBooksHandoff(reseal(unknown)), /not in core.accounts/);
  const drift = clone(clientHandoffV010());
  const tb = (drift['core'] as Record<string, unknown>)['trialBalance'] as Record<string, unknown>;
  tb['totalDebitCents'] = '1';
  assertRefuses(() => importClientBooksHandoff(reseal(drift)), /does not tie/);
  const fmt = clone(clientHandoffV010());
  fmt['format'] = 'quickbooks';
  assertRefuses(() => importClientBooksHandoff(reseal(fmt)), /not a Sovereign Portable Exchange/);
});

test('header validation: minor, currency, timestamps, fiscal year, hash format, extensions', () => {
  assert.equal(typeof assertRefuses, 'function');
  const cases: [string, unknown, RegExp][] = [
    ['schemaMinor', -1, /schemaMinor/],
    ['schemaMinor', 1.5, /schemaMinor/],
    ['currency', 'EUR', /currency/],
    ['exportedAt', 'yesterday', /exportedAt/],
    ['exportedAt', '2026-02-30T00:00:00Z', /exportedAt/],
    ['fiscalYear', 12, /fiscalYear/],
    ['integritySha256', 'abc', /integritySha256/],
    ['extensions', [], /extensions/],
    ['entityName', '', /entityName/],
  ];
  for (const [key, value, pattern] of cases) {
    const obj = clone(clientHandoffV010());
    obj[key] = value;
    const raw = key === 'integritySha256' ? JSON.stringify(obj) : reseal(obj);
    assertRefuses(() => importClientBooksHandoff(raw), pattern);
  }
});

test('Prior-Year Hard Lock never moves backwards and AJEs inside a locked period are flagged', () => {
  assert.equal(typeof assertRefuses, 'function');
  const kept = importCpaAjeReturn(ajeReturnText(), {
    currentPriorYearLock: { lockedThroughDate: '2026-06-30', lockedBy: 'owner', reason: 'later close' },
  });
  assert.equal(kept.priorYearLockApplied, false);
  assert.equal(kept.priorYearLock?.lockedThroughDate, '2026-06-30');
  const notApplied = importCpaAjeReturn(ajeReturnText(), { applyPriorYearLock: false });
  assert.equal(notApplied.priorYearLock, null);
  const flagged = importCpaAjeReturn(ajeReturnText());
  assert.ok(flagged.compatibilityWarnings.some((w) => w.includes('Prior-Year Hard Lock')));
  const badLock = clone(JSON.parse(ajeReturnText()));
  ((badLock['core'] as Record<string, unknown>)['priorYearLock'] as Record<string, unknown>)['lockedThroughDate'] = '2025-13-01';
  assertRefuses(() => importCpaAjeReturn(reseal(badLock)), /lockedThroughDate/);
});

test('CPA return entries must be marked cpa-aje; export forces the marker and deterministic ids', () => {
  assert.equal(typeof assertRefuses, 'function');
  const obj = clone(JSON.parse(ajeReturnText()));
  const entries = (obj['core'] as Record<string, unknown>)['journalEntries'] as Record<string, unknown>[];
  (entries[0] as Record<string, unknown>)['source'] = 'client';
  assertRefuses(() => importCpaAjeReturn(reseal(obj)), /source 'cpa-aje'/);
  const input = {
    producerVersion: '4.2.0', exportedAt: '2026-02-01T00:00:00Z', fiscalYear: 2025, entityName: 'Example',
    accounts: ACCOUNTS,
    adjustingEntries: [{ date: '2025-12-31', memo: 'auto id', source: 'client', lines: [{ account: '6000', amountCents: 5n }, { account: '1500', amountCents: -5n }] }],
  };
  const a = exportCpaAjeReturn(input);
  const b = exportCpaAjeReturn(input);
  assert.equal(a.integritySha256, b.integritySha256);
  assert.match(a.core.journalEntries[0]?.id ?? '', /^cpa-aje-[0-9a-f]{32}$/);
  assert.equal(a.core.journalEntries[0]?.source, 'cpa-aje');
});

test('deep nesting, oversized input and non-finite numbers are refused without crashing', () => {
  assert.equal(typeof assertRefuses, 'function');
  const deep = '['.repeat(5000) + ']'.repeat(5000);
  assertRefuses(() => importClientBooksHandoff(deep), /nested deeper|must be a JSON object/);
  const huge = '"' + 'a'.repeat(64 * 1024 * 1024 + 1) + '"';
  assertRefuses(() => importClientBooksHandoff(huge), /larger than/);
  const raw = text(clientHandoffV010()).replace('"core": {', '"extensions": { "big": 1e400 }, "core": {');
  assertRefuses(() => importClientBooksHandoff(raw), /non-finite/);
});
