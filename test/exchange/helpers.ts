import {
  computeIntegrity,
  exportClientBooksHandoff,
  serializeExchange,
  type ExchangeAccountInput,
  type SovereignExchangeEnvelope,
} from '../../src/exchange/index.ts';

export const ACCOUNTS: ExchangeAccountInput[] = [
  { number: '1000', name: 'Checking', class: 'A' },
  { number: '1500', name: 'Equipment', class: 'A' },
  { number: '2000', name: 'Accounts Payable', class: 'L' },
  { number: '3000', name: 'Owner Equity', class: 'E' },
  { number: '4000', name: 'Sales', class: 'R' },
  { number: '6000', name: 'Depreciation Expense', class: 'X' },
  { number: '6100', name: 'Rent Expense', class: 'X' },
];

export function clientHandoffV010(): SovereignExchangeEnvelope {
  return exportClientBooksHandoff({
    producerVersion: '0.1.0',
    exportedAt: '2026-01-15T12:00:00Z',
    fiscalYear: 2025,
    entityName: 'Example Widget Co. (SYNTHETIC)',
    accounts: ACCOUNTS,
    journalEntries: [
      { id: 'je-1', date: '2025-01-02', memo: 'Owner investment', lines: [{ account: '1000', amountCents: 5000000n }, { account: '3000', amountCents: -5000000n }] },
      { id: 'je-2', date: '2025-03-10', memo: 'Equipment purchase', lines: [{ account: '1500', amountCents: '1200000' }, { account: '1000', amountCents: '-1200000' }] },
      { id: 'je-3', date: '2025-06-30', memo: 'Sales deposit', lines: [{ account: '1000', amountCents: 800000n }, { account: '4000', amountCents: -800000n }] },
      { id: 'je-4', date: '2025-07-01', memo: 'Rent', lines: [{ account: '6100', amountCents: 250000n }, { account: '2000', amountCents: -250000n }] },
    ],
  });
}

type Mutable = Record<string, unknown>;

/** Deep-clone an envelope into a mutable plain object. */
export function clone(env: unknown): Mutable {
  return JSON.parse(JSON.stringify(env)) as Mutable;
}

/** Recompute integritySha256 after a deliberate edit, simulating a producer (not a tamperer). */
export function reseal(obj: Mutable): string {
  obj['integritySha256'] = computeIntegrity(obj as never);
  return JSON.stringify(obj);
}

export function text(env: SovereignExchangeEnvelope): string {
  return serializeExchange(env);
}
