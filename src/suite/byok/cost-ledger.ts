/**
 * Per-client/engagement BYOK UsageCostLedger and pass-through billing JSON/CSV exporter.
 * Tags every entry as 'estimated' vs 'provider-reported' with mandatory disclosure and
 * neutralizes CSV formula injection (FM-006, FM-016, FM-023).
 */
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { ensureSafeDir, readJsonFileOrNull, writeJsonAtomic } from '../../modules/fs-atomic.ts';
import {
  BYOK_COST_DISCLOSURE,
  assertFiniteNonNeg,
  assertSafeKey,
  centsToUsd,
  microCentsToCents,
  type ByokRuntimeProvider,
  type CostSource,
} from './rate-table.ts';
import type { ByokRoutingTier, ByokTaskIntent } from './intent-routing.ts';

/** Default client/engagement tag when none is specified. */
export const UNASSIGNED_COST_TAG = 'unassigned';

/** Versioned schema tag for pass-through billing JSON exports. */
export const PASSTHROUGH_EXPORT_SCHEMA_VERSION = 'sovereign.byok-passthrough.v1';

/** One recorded BYOK usage & cost ledger entry. */
export interface UsageLedgerEntry {
  readonly id: string;
  readonly timestamp: string;
  readonly clientId: string;
  readonly engagementId: string;
  readonly provider: ByokRuntimeProvider;
  readonly model: string;
  readonly intent: ByokTaskIntent;
  readonly tier: ByokRoutingTier | 0;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cachedInputTokens: number;
  readonly costMicroCents: number;
  readonly costCents: number;
  readonly costUsd: number;
  readonly costSource: CostSource;
  readonly disclosure: string;
}

/** Input required to append a usage entry. */
export interface RecordUsageInput {
  readonly clientId?: string;
  readonly engagementId?: string;
  readonly provider: ByokRuntimeProvider;
  readonly model: string;
  readonly intent: ByokTaskIntent;
  readonly tier: ByokRoutingTier | 0;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cachedInputTokens?: number;
  readonly costMicroCents: number;
  readonly costSource: CostSource;
  readonly disclosure: string;
}

/** Filter criteria for querying the usage cost ledger. */
export interface UsageLedgerFilter {
  readonly clientId?: string;
  readonly engagementId?: string;
  readonly provider?: ByokRuntimeProvider;
  readonly costSource?: CostSource;
}

/** Per-client/engagement cost rollup separating estimated vs provider-reported totals. */
export interface UsageRollup {
  readonly clientId: string;
  readonly engagementId: string;
  readonly callCount: number;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly estimatedCostCents: number;
  readonly providerReportedCostCents: number;
  readonly totalCostCents: number;
  readonly totalCostUsd: number;
  readonly disclosure: string;
}

/** Versioned pass-through billing JSON export payload. */
export interface PassThroughExportPayload {
  readonly schemaVersion: typeof PASSTHROUGH_EXPORT_SCHEMA_VERSION;
  readonly exportedAt: string;
  readonly disclosure: string;
  readonly entryCount: number;
  readonly estimatedCostCents: number;
  readonly providerReportedCostCents: number;
  readonly totalCostCents: number;
  readonly totalCostUsd: number;
  readonly rollups: readonly UsageRollup[];
  readonly entries: readonly UsageLedgerEntry[];
}

const DANGEROUS_CSV_PREFIX = /^[\t\r\n ]*[=+\-@]|^[\t\r]/;
const CSV_NEEDS_QUOTING = /[,"\n\r]/;

function ledgerPath(dataDir: string): string {
  return join(ensureSafeDir(dataDir), '.sovereign', 'byok-cost-ledger.json');
}

function normalizeTag(raw: string | undefined): string {
  const trimmed = (raw ?? '').trim();
  if (trimmed.length === 0) return UNASSIGNED_COST_TAG;
  assertSafeKey(trimmed, 'client/engagement tag');
  return trimmed;
}

/** Neutralizes spreadsheet formula injection (FM-016), including after leading whitespace. */
export function formatSafeCsvCell(value: string | number): string {
  const raw = String(value);
  const safe = DANGEROUS_CSV_PREFIX.test(raw) ? `'${raw}` : raw;
  return CSV_NEEDS_QUOTING.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
}

function matchesFilter(entry: UsageLedgerEntry, filter: UsageLedgerFilter): boolean {
  if (filter.clientId !== undefined && entry.clientId !== filter.clientId) return false;
  if (filter.engagementId !== undefined && entry.engagementId !== filter.engagementId) return false;
  if (filter.provider !== undefined && entry.provider !== filter.provider) return false;
  return filter.costSource === undefined || entry.costSource === filter.costSource;
}

function sumCostMicros(entries: readonly UsageLedgerEntry[]): { readonly est: number; readonly rep: number } {
  let est = 0;
  let rep = 0;
  for (const e of entries) {
    if (e.costSource === 'provider-reported') rep += e.costMicroCents;
    else est += e.costMicroCents;
  }
  return { est, rep };
}

function summarizeBucket(bucket: readonly UsageLedgerEntry[]): UsageRollup {
  const first = bucket[0] as UsageLedgerEntry;
  let inTok = 0;
  let outTok = 0;
  for (const e of bucket) {
    inTok += e.inputTokens;
    outTok += e.outputTokens;
  }
  const { est, rep } = sumCostMicros(bucket);
  const totalCents = microCentsToCents(est + rep);
  return {
    clientId: first.clientId,
    engagementId: first.engagementId,
    callCount: bucket.length,
    inputTokens: inTok,
    outputTokens: outTok,
    estimatedCostCents: microCentsToCents(est),
    providerReportedCostCents: microCentsToCents(rep),
    totalCostCents: totalCents,
    totalCostUsd: centsToUsd(totalCents),
    disclosure: BYOK_COST_DISCLOSURE,
  };
}

/** Computes client/engagement rollups from a list of ledger entries. */
export function buildClientRollups(entries: readonly UsageLedgerEntry[]): UsageRollup[] {
  const grouped = new Map<string, UsageLedgerEntry[]>();
  for (const e of entries) {
    const key = `${e.clientId}::${e.engagementId}`;
    const bucket = grouped.get(key) ?? [];
    bucket.push(e);
    grouped.set(key, bucket);
  }
  return [...grouped.values()].map(summarizeBucket).sort((a, b) => a.clientId.localeCompare(b.clientId));
}

/** Exports pass-through billing JSON with mandatory disclosure and estimated/reported breakdown. */
export function exportPassThroughJson(entries: readonly UsageLedgerEntry[]): PassThroughExportPayload {
  const { est, rep } = sumCostMicros(entries);
  const totalCents = microCentsToCents(est + rep);
  return {
    schemaVersion: PASSTHROUGH_EXPORT_SCHEMA_VERSION,
    exportedAt: new Date().toISOString(),
    disclosure: BYOK_COST_DISCLOSURE,
    entryCount: entries.length,
    estimatedCostCents: microCentsToCents(est),
    providerReportedCostCents: microCentsToCents(rep),
    totalCostCents: totalCents,
    totalCostUsd: centsToUsd(totalCents),
    rollups: buildClientRollups(entries),
    entries,
  };
}

const CSV_HEADERS = [
  'id', 'timestamp', 'client_id', 'engagement_id', 'provider', 'model', 'intent', 'tier',
  'input_tokens', 'output_tokens', 'cached_input_tokens', 'cost_source', 'cost_cents', 'cost_usd', 'disclosure',
].join(',');

function entryToCsvRow(e: UsageLedgerEntry): string {
  return [
    e.id, e.timestamp, e.clientId, e.engagementId, e.provider, e.model, e.intent, e.tier,
    e.inputTokens, e.outputTokens, e.cachedInputTokens, e.costSource, e.costCents, e.costUsd, e.disclosure,
  ].map(formatSafeCsvCell).join(',');
}

/** Exports FM-016 formula-safe CSV for client pass-through billing. */
export function exportPassThroughCsv(entries: readonly UsageLedgerEntry[]): string {
  return [CSV_HEADERS, ...entries.map(entryToCsvRow)].join('\n') + '\n';
}

function loadPersistedEntries(dataDir: string): UsageLedgerEntry[] {
  const persisted = readJsonFileOrNull(ledgerPath(dataDir));
  if (!Array.isArray(persisted)) return [];
  return persisted.filter((item): item is UsageLedgerEntry => item !== null && typeof item === 'object');
}

/** Append-only per-client/engagement BYOK usage & cost ledger with atomic persistence (FM-006). */
export class UsageCostLedger {
  private readonly entries: UsageLedgerEntry[];
  private readonly dataDir: string | null;

  constructor(dataDir?: string) {
    this.dataDir = dataDir ?? null;
    this.entries = this.dataDir === null ? [] : loadPersistedEntries(this.dataDir);
  }

  /** Appends a usage entry and atomically persists when bound to a dataDir. */
  record(input: RecordUsageInput): UsageLedgerEntry {
    const costMicroCents = Math.round(assertFiniteNonNeg(input.costMicroCents, 'costMicroCents'));
    const costCents = microCentsToCents(costMicroCents);
    const entry: UsageLedgerEntry = {
      id: randomUUID(),
      timestamp: new Date().toISOString(),
      clientId: normalizeTag(input.clientId),
      engagementId: normalizeTag(input.engagementId),
      provider: input.provider,
      model: input.model,
      intent: input.intent,
      tier: input.tier,
      inputTokens: Math.round(assertFiniteNonNeg(input.inputTokens, 'inputTokens')),
      outputTokens: Math.round(assertFiniteNonNeg(input.outputTokens, 'outputTokens')),
      cachedInputTokens: Math.round(assertFiniteNonNeg(input.cachedInputTokens ?? 0, 'cachedInputTokens')),
      costMicroCents,
      costCents,
      costUsd: centsToUsd(costCents),
      costSource: input.costSource,
      disclosure: input.disclosure,
    };
    this.entries.push(entry);
    if (this.dataDir !== null) writeJsonAtomic(ledgerPath(this.dataDir), this.entries);
    return entry;
  }

  /** Lists recorded entries matching an optional filter. */
  list(filter?: UsageLedgerFilter): UsageLedgerEntry[] {
    if (filter === undefined) return [...this.entries];
    return this.entries.filter((e) => matchesFilter(e, filter));
  }

  /** Returns per-client/engagement cost rollups. */
  rollupByClient(filter?: UsageLedgerFilter): UsageRollup[] {
    return buildClientRollups(this.list(filter));
  }
}
