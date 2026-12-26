/**
 * CPA adjusting-entry return: a CPA on any release exports AJEs plus an optional Prior-Year Hard
 * Lock in strictly backward-compatible schemaMajor 1, schemaMinor 0 core format, and an old
 * perpetual-snapshot client imports them idempotently.
 */
import { canonicalExchangeJson, parseExchangeJson, refuse, viewAs } from './json.ts';
import { buildCore } from './build.ts';
import { openEnvelope, sealEnvelope } from './envelope.ts';
import { cloneLock, readCore, warnStripped } from './read.ts';
import { addEntryBalances, trialBalanceFromBalances, validateEntries, type BalanceMap } from './validate.ts';
import type {
  CpaAjeReturnInput,
  ExchangeJournalEntry,
  ImportedAjeReturn,
  ImportAjeOptions,
  PriorYearLock,
  SovereignExchangeEnvelope,
} from './types.ts';

/** Exports the CPA's adjusting journal entries (forced `source: 'cpa-aje'`) as a `cpa-aje-return` envelope at schemaMinor 0. */
export function exportCpaAjeReturn(input: CpaAjeReturnInput): SovereignExchangeEnvelope {
  const adjustingEntries = input.adjustingEntries.map((e) => ({ ...e, source: 'cpa-aje' }));
  const core = buildCore({
    accounts: input.accounts,
    journalEntries: adjustingEntries,
    defaultSource: 'cpa-aje',
    ...(input.priorYearLock === undefined ? {} : { priorYearLock: input.priorYearLock }),
  });
  const env = sealEnvelope(
    {
      schemaMinor: 0,
      producerVersion: input.producerVersion,
      kind: 'cpa-aje-return',
      exportedAt: input.exportedAt,
      fiscalYear: input.fiscalYear,
      entityName: input.entityName,
      ...(input.producerApp === undefined ? {} : { producerApp: input.producerApp }),
      ...(input.extensions === undefined ? {} : { extensions: input.extensions }),
    },
    core,
  );
  return viewAs(env);
}

function entryFingerprint(entry: ExchangeJournalEntry): string {
  return canonicalExchangeJson(viewAs(entry));
}

interface DedupeResult {
  readonly accepted: ExchangeJournalEntry[];
  readonly skipped: string[];
}

function dedupe(incoming: readonly ExchangeJournalEntry[], existing: readonly ExchangeJournalEntry[], warnings: string[]): DedupeResult {
  const known = new Map(existing.map((e) => [e.id, entryFingerprint(e)]));
  const accepted: ExchangeJournalEntry[] = [];
  const skipped: string[] = [];
  for (const aje of incoming) {
    const prior = known.get(aje.id);
    if (prior === undefined) {
      accepted.push(aje);
    } else if (prior === entryFingerprint(aje)) {
      skipped.push(aje.id);
    } else {
      refuse(`AJE ${aje.id} was already imported with different content; refusing to overwrite it`);
    }
  }
  if (skipped.length > 0) warnings.push(`skipped ${skipped.length} AJE(s) already imported (idempotent re-import)`);
  return { accepted, skipped };
}

interface LockDecision {
  readonly lock: PriorYearLock | null;
  readonly applied: boolean;
}

function decideLock(incoming: PriorYearLock | null, options: ImportAjeOptions, warnings: string[]): LockDecision {
  const current = options.currentPriorYearLock ?? null;
  if (incoming === null || options.applyPriorYearLock === false) return { lock: current, applied: false };
  if (current !== null && incoming.lockedThroughDate < current.lockedThroughDate) {
    warnings.push(`kept existing Prior-Year Hard Lock through ${current.lockedThroughDate}; the CPA's lock through ${incoming.lockedThroughDate} is earlier`);
    return { lock: current, applied: false };
  }
  return { lock: cloneLock(incoming), applied: true };
}

function warnLockedAjes(ajes: readonly ExchangeJournalEntry[], lock: PriorYearLock | null, warnings: string[]): void {
  if (lock === null) return;
  const inside = ajes.filter((a) => a.date <= lock.lockedThroughDate).map((a) => a.id);
  if (inside.length > 0) {
    warnings.push(`${inside.length} AJE(s) dated on or before the Prior-Year Hard Lock ${lock.lockedThroughDate}: ${inside.slice(0, 20).join(', ')}`);
  }
}

function combinedBalances(client: readonly ExchangeJournalEntry[], ajes: readonly ExchangeJournalEntry[]): BalanceMap {
  const balances: BalanceMap = new Map();
  addEntryBalances(balances, client);
  addEntryBalances(balances, ajes);
  return balances;
}

/** Imports a CPA AJE return on the client: verifies integrity, balance and duplicates, and optionally applies the lock. */
export function importCpaAjeReturn(rawJson: string, options: ImportAjeOptions = {}): ImportedAjeReturn {
  const warnings: string[] = [];
  const parsed = parseExchangeJson(rawJson);
  warnStripped(parsed.strippedKeys, warnings);
  const env = openEnvelope(parsed.value, 'cpa-aje-return', warnings);
  const read = readCore(env, warnings);
  const notAje = read.entries.filter((e) => e.source !== 'cpa-aje');
  if (notAje.length > 0) refuse(`cpa-aje-return entries must have source 'cpa-aje' (${notAje.length} did not)`);
  const existing = options.existingAjes ?? [];
  validateEntries(existing, new Set([...read.numbers, ...existing.flatMap((e) => e.lines.map((l) => l.account))]));
  const { accepted, skipped } = dedupe(read.entries, existing, warnings);
  const lock = decideLock(read.priorYearLock, options, warnings);
  warnLockedAjes(accepted, lock.lock, warnings);
  const client = options.clientJournalEntries ?? [];
  const allAjes = [...existing, ...accepted];
  const balances = combinedBalances(client, allAjes);
  const asOf = read.trialBalance.asOf;
  return {
    envelope: viewAs(env),
    acceptedAjes: accepted,
    skippedDuplicateIds: skipped,
    priorYearLock: lock.lock,
    priorYearLockApplied: lock.applied,
    resultingTrialBalance: trialBalanceFromBalances(balances, client.length === 0 ? asOf : latestDate(client, allAjes, asOf)),
    compatibilityWarnings: warnings,
  };
}

function latestDate(client: readonly ExchangeJournalEntry[], ajes: readonly ExchangeJournalEntry[], fallback: string | null): string | null {
  const dates = [...client, ...ajes].map((e) => e.date).sort();
  return dates[dates.length - 1] ?? fallback;
}

