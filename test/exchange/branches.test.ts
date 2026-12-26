import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  exportClientBooksHandoff,
  exportCpaAjeReturn,
  importClientBooksHandoff,
  importCpaAjeReturn,
  serializeExchange,
} from '../../src/exchange/index.ts';
import { ACCOUNTS, clientHandoffV010, clone, reseal, text } from './helpers.ts';

const HEADER = { producerVersion: '0.1.0', exportedAt: '2026-01-15T12:00:00Z', fiscalYear: 2025, entityName: 'Example' };

test('export options: producer app, extensions, schemaMinor, prior-year lock, defaults and normal sides', () => {
  const pollution = JSON.parse('{"ok": 1, "__proto__": {"x": 1}, "nil": null}') as Record<string, unknown>;
  const env = exportClientBooksHandoff({
    ...HEADER,
    producerApp: 'sovereign-books-personal',
    schemaMinor: 3,
    extensions: pollution as Record<string, never>,
    accounts: [...ACCOUNTS, { number: '2100', name: 'Loan', class: 'L', normal: 'C' }],
    journalEntries: [
      { date: '2025-02-01', memo: 'Auto id', kind: 'opening', lines: [{ account: '1000', amountCents: 10n, memo: 'cash' }, { account: '3000', amountCents: -10n }] },
    ],
    priorYearLock: { lockedThroughDate: '2024-12-31', lockedBy: 'owner', reason: 'closed' },
  });
  assert.equal(env.producerApp, 'sovereign-books-personal');
  assert.equal(env.schemaMinor, 3);
  assert.equal(env.core.priorYearLock?.lockedBy, 'owner');
  assert.equal(env.core.accounts.find((a) => a.number === '2100')?.normal, 'C');
  assert.equal(env.core.accounts.find((a) => a.number === '4000')?.normal, 'C');
  assert.equal(env.core.accounts.find((a) => a.number === '6000')?.normal, 'D');
  assert.match(env.core.journalEntries[0]?.id ?? '', /^client-[0-9a-f]{32}$/);
  assert.equal(Object.hasOwn(env.extensions ?? {}, '__proto__'), false);
  assert.equal((env.extensions ?? {})['nil'], null);
  const back = importClientBooksHandoff(serializeExchange(env));
  assert.equal(back.priorYearLock?.lockedThroughDate, '2024-12-31');
  assert.ok(back.compatibilityWarnings.some((w) => w.includes('schemaMinor 3')));

  const empty = exportClientBooksHandoff({ ...HEADER, accounts: [], journalEntries: [] });
  assert.equal(empty.core.trialBalance.asOf, null);
  assert.throws(() => exportClientBooksHandoff({ ...HEADER, accounts: ACCOUNTS, journalEntries: [], extensions: [] as unknown as Record<string, never> }), /extensions must be an object/);
  assert.throws(() => exportClientBooksHandoff({ ...HEADER, producerVersion: '', accounts: [], journalEntries: [] }), /producerVersion/);
  assert.throws(() => exportClientBooksHandoff({ ...HEADER, exportedAt: '2026-01-15', accounts: [], journalEntries: [] }), /exportedAt/);
  assert.throws(() => exportClientBooksHandoff({ ...HEADER, schemaMinor: -2, accounts: [], journalEntries: [] }), /schemaMinor/);
  assert.throws(() => exportClientBooksHandoff({ ...HEADER, accounts: [], journalEntries: [], priorYearLock: { lockedThroughDate: 'bad', lockedBy: 'x', reason: 'y' } }), /lockedThroughDate/);
});

test('knownAccounts option warns about accounts missing from the receiving chart', () => {
  const warned = importClientBooksHandoff(text(clientHandoffV010()), { knownAccounts: ['1000'] });
  assert.ok(warned.compatibilityWarnings.some((w) => w.includes('not in the receiving chart')));
  const fine = importClientBooksHandoff(text(clientHandoffV010()), { knownAccounts: ACCOUNTS.map((a) => a.number) });
  assert.deepEqual(fine.compatibilityWarnings, []);
});

test('structural validation failures are refused with clear messages', () => {
  const mutate = (fn: (o: Record<string, unknown>, core: Record<string, unknown>) => void): string => {
    const o = clone(clientHandoffV010());
    fn(o, o['core'] as Record<string, unknown>);
    return reseal(o);
  };
  const cases: [string, RegExp][] = [
    [mutate((_o, c) => { c['accounts'] = 'nope'; }), /accounts must be an array/],
    [mutate((_o, c) => { (c['accounts'] as unknown[]).push((c['accounts'] as unknown[])[0]); }), /duplicate account number/],
    [mutate((_o, c) => { ((c['accounts'] as Record<string, unknown>[])[0] as Record<string, unknown>)['class'] = 'Z'; }), /class must be/],
    [mutate((_o, c) => { ((c['accounts'] as Record<string, unknown>[])[0] as Record<string, unknown>)['normal'] = 'X'; }), /normal must be/],
    [mutate((_o, c) => { (c['accounts'] as unknown[])[0] = 5; }), /must be an object/],
    [mutate((_o, c) => { ((c['journalEntries'] as Record<string, unknown>[])[1] as Record<string, unknown>)['id'] = 'je-1'; }), /duplicate entry id/],
    [mutate((_o, c) => { ((c['journalEntries'] as Record<string, unknown>[])[1] as Record<string, unknown>)['id'] = 7; }), /non-empty string/],
    [mutate((_o, c) => { ((c['journalEntries'] as Record<string, unknown>[])[1] as Record<string, unknown>)['date'] = '2025-02-30'; }), /YYYY-MM-DD/],
    [mutate((_o, c) => { ((c['journalEntries'] as Record<string, unknown>[])[1] as Record<string, unknown>)['kind'] = 'weird'; }), /kind must be/],
    [mutate((_o, c) => { ((c['journalEntries'] as Record<string, unknown>[])[1] as Record<string, unknown>)['lines'] = []; }), /at least two lines/],
    [mutate((_o, c) => { (((c['journalEntries'] as Record<string, unknown>[])[1] as Record<string, unknown>)['lines'] as Record<string, unknown>[])[0]!['memo'] = 3; }), /memo must be a string/],
    [mutate((_o, c) => { (((c['journalEntries'] as Record<string, unknown>[])[1] as Record<string, unknown>)['lines'] as unknown[])[0] = null; }), /must be an object/],
    [mutate((_o, c) => { (((c['journalEntries'] as Record<string, unknown>[])[1] as Record<string, unknown>)['lines'] as Record<string, unknown>[])[0]!['amountCents'] = '9999999999999999'; }), /supported cents range/],
    [mutate((_o, c) => { (((c['journalEntries'] as Record<string, unknown>[])[1] as Record<string, unknown>)['lines'] as Record<string, unknown>[])[0]!['amountCents'] = '012'; }), /integer-cent string/],
    [mutate((_o, c) => { c['trialBalance'] = null; }), /trialBalance must be an object/],
    [mutate((_o, c) => { ((c['trialBalance'] as Record<string, unknown>)['rows'] as Record<string, unknown>[])[0]!['debitCents'] = '-1'; }), /must not be negative/],
    [mutate((_o, c) => { ((c['trialBalance'] as Record<string, unknown>)['rows'] as Record<string, unknown>[])[0]!['balanceCents'] = '1'; }), /must equal debitCents/],
    [mutate((_o, c) => { const rows = (c['trialBalance'] as Record<string, unknown>)['rows'] as unknown[]; rows.push(rows[0]); }), /more than once/],
    [mutate((_o, c) => { (c['trialBalance'] as Record<string, unknown>)['asOf'] = 'soon'; }), /asOf/],
    [mutate((_o, c) => { c['priorYearLock'] = 'locked'; }), /priorYearLock must be an object/],
    [mutate((o) => { o['core'] = []; }), /core must be an object/],
    [mutate((o) => { o['schemaMajor'] = { v: 1 }; }), /schemaMajor object/],
    [mutate((o) => { o['kind'] = ['x']; }), /kind 'object'/],
  ];
  for (const [raw, pattern] of cases) {
    assert.throws(() => importClientBooksHandoff(raw), pattern, raw.slice(0, 80));
  }
  const bom = '\uFEFF' + text(clientHandoffV010());
  assert.equal(importClientBooksHandoff(bom).journalEntries.length, 4);
});

test('trial balance rows with zero balances and gross columns still tie', () => {
  const o = clone(clientHandoffV010());
  const tb = (o['core'] as Record<string, unknown>)['trialBalance'] as Record<string, unknown>;
  (tb['rows'] as unknown[]).push({ account: '9998', debitCents: '0', creditCents: '0', balanceCents: '0' });
  assert.equal(importClientBooksHandoff(reseal(o)).journalEntries.length, 4);
});

test('CPA return edge cases: no lock, earlier lock kept, client entries outside the CPA chart, latest date', () => {
  const ret = exportCpaAjeReturn({
    ...HEADER, producerVersion: '4.2.0', producerApp: 'sovereign-accounting', extensions: { note: 'x' },
    accounts: ACCOUNTS,
    adjustingEntries: [{ id: 'aje-late', date: '2026-01-05', memo: 'late', lines: [{ account: '6000', amountCents: 100n }, { account: '1500', amountCents: -100n }] }],
  });
  const noLock = importCpaAjeReturn(text(ret));
  assert.equal(noLock.priorYearLock, null);
  assert.equal(noLock.resultingTrialBalance.asOf, '2026-01-05');
  const client = clientHandoffV010().core.journalEntries;
  const withClient = importCpaAjeReturn(text(ret), {
    clientJournalEntries: [...client, { id: 'x', date: '2025-01-01', memo: 'm', kind: 'book', source: 'client', lines: [{ account: '7777', amountCents: '5' }, { account: '8888', amountCents: '-5' }] }],
    currentPriorYearLock: { lockedThroughDate: '2024-12-31', lockedBy: 'owner', reason: 'prior' },
  });
  assert.ok(withClient.resultingTrialBalance.rows.some((r) => r.account === '7777'));
  assert.equal(withClient.resultingTrialBalance.asOf, '2026-01-05');
  const locked = exportCpaAjeReturn({
    ...HEADER, producerVersion: '4.2.0', accounts: ACCOUNTS,
    adjustingEntries: [{ id: 'aje-old', date: '2025-06-01', memo: 'old', lines: [{ account: '6000', amountCents: 100n }, { account: '1500', amountCents: -100n }] }],
    priorYearLock: { lockedThroughDate: '2025-12-31', lockedBy: 'cpa', reason: 'filed' },
  });
  const kept = importCpaAjeReturn(text(locked), { currentPriorYearLock: { lockedThroughDate: '2026-03-31', lockedBy: 'owner', reason: 'later' } });
  assert.equal(kept.priorYearLockApplied, false);
  assert.ok(kept.compatibilityWarnings.some((w) => w.includes('is earlier')));
});
