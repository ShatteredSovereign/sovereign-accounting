/**
 * Editable micro-cent BYOK LocalRateTable with explicit estimated vs provider-reported cost tagging.
 * Uses integer micro-cents (1 cent = 1,000,000 micro-cents) to avoid floating-point drift (FM-023, FM-029).
 */
import { join } from 'node:path';
import { fail } from '../../core/errors.ts';
import { ensureSafeDir, readJsonFileOrNull, writeJsonAtomic } from '../../modules/fs-atomic.ts';

/** Integer micro-cents per 1 US cent ($0.01). */
export const MICRO_CENTS_PER_CENT = 1_000_000;

/** Integer micro-cents per 1 US dollar ($1.00). */
export const MICRO_CENTS_PER_USD = 100_000_000;
const CENTS_DISPLAY_SCALE = 10_000;
const USD_DISPLAY_SCALE = 1_000_000;
const CENTS_PER_USD = 100;
const TOKENS_PER_MILLION = 1_000_000;
const CACHED_INPUT_DISCOUNT = 0.5;

/** Mandatory disclosure for estimated costs derived from the local editable rate table. */
export const BYOK_COST_DISCLOSURE =
  'Estimated cost computed from your local editable rate table — NOT a verified provider invoice. Reconcile against your provider billing statement before client pass-through billing.';

/** Disclosure attached when a provider response explicitly reports exact USD cost. */
export const BYOK_PROVIDER_REPORTED_DISCLOSURE =
  'Provider-reported usage cost returned in the API response. Verify against your provider monthly statement before final invoicing.';

/** Supported BYOK provider identifiers matching sovereign-model-router (6 providers). */
export type ByokProviderId = 'openai' | 'openrouter' | 'anthropic' | 'xai' | 'gemini' | 'ollama';

/** Supported assistant runtime mode (deterministic offline or one of the 6 BYOK providers). */
export type ByokRuntimeProvider = 'deterministic' | ByokProviderId;

/** Provenance tag distinguishing local-rate-table estimates from provider-reported billing figures. */
export type CostSource = 'estimated' | 'provider-reported';

/** Editable per-model token pricing entry in integer micro-cents per 1,000,000 tokens. */
export interface ModelRateEntry {
  readonly provider: ByokProviderId;
  readonly model: string;
  readonly inputMicroCentsPer1M: number;
  readonly outputMicroCentsPer1M: number;
  readonly cachedInputMicroCentsPer1M: number;
  readonly updatedAt: string;
}

/** Token usage input for computing micro-cent request cost. */
export interface TokenCostInput {
  readonly provider: ByokProviderId;
  readonly model: string;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cachedInputTokens?: number;
  readonly providerReportedCostUsd?: number;
}

/** Computed token cost tagged with provenance and mandatory disclosure. */
export interface ComputedTokenCost {
  readonly costSource: CostSource;
  readonly costMicroCents: number;
  readonly costCents: number;
  readonly costUsd: number;
  readonly disclosure: string;
}

const PROTOTYPE_KEYS: ReadonlySet<string> = new Set(['__proto__', 'constructor', 'prototype']);

export const VALID_BYOK_PROVIDERS: ReadonlySet<string> = new Set<ByokProviderId>([
  'openai',
  'openrouter',
  'anthropic',
  'xai',
  'gemini',
  'ollama',
]);

/** Guards against prototype pollution keys (FM-014). */
export function assertSafeKey(key: string, label: string): void {
  if (key.trim().length === 0 || PROTOTYPE_KEYS.has(key)) {
    fail('INVALID_INPUT', `Invalid ${label}: "${key}"`);
  }
}

/** Validates a finite non-negative number (FM-029). */
export function assertFiniteNonNeg(value: number, label: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    fail('INVALID_INPUT', `${label} must be a finite non-negative number`);
  }
  return value;
}

/** Converts integer micro-cents to US cents (rounded to 4 decimal places for display). */
export function microCentsToCents(microCents: number): number {
  assertFiniteNonNeg(microCents, 'microCents');
  return Math.round((microCents / MICRO_CENTS_PER_CENT) * CENTS_DISPLAY_SCALE) / CENTS_DISPLAY_SCALE;
}

/** Converts US cents to USD (rounded to 6 decimal places for display). */
export function centsToUsd(cents: number): number {
  assertFiniteNonNeg(cents, 'cents');
  return Math.round((cents / CENTS_PER_USD) * USD_DISPLAY_SCALE) / USD_DISPLAY_SCALE;
}

function makeDefaultRate(
  provider: ByokProviderId,
  model: string,
  inputUsdPer1M: number,
  outputUsdPer1M: number,
): ModelRateEntry {
  const inputMicro = Math.round(inputUsdPer1M * MICRO_CENTS_PER_USD);
  const outputMicro = Math.round(outputUsdPer1M * MICRO_CENTS_PER_USD);
  return {
    provider,
    model,
    inputMicroCentsPer1M: inputMicro,
    outputMicroCentsPer1M: outputMicro,
    cachedInputMicroCentsPer1M: Math.round(inputMicro * CACHED_INPUT_DISCOUNT),
    updatedAt: '2026-12-25T00:00:00.000Z',
  };
}

const DEFAULT_RATE_SPECS: readonly string[] = [
  'openai|gpt-4o-mini|0.15|0.6',
  'openai|gpt-4o|2.5|10',
  'openrouter|openai/gpt-4o-mini|0.15|0.6',
  'openrouter|anthropic/claude-sonnet-4|3|15',
  'anthropic|claude-3-5-haiku-latest|0.8|4',
  'anthropic|claude-sonnet-4-20250514|3|15',
  'xai|grok-3-mini|0.3|0.5',
  'xai|grok-3|3|15',
  'gemini|gemini-2.5-flash|0.15|0.6',
  'gemini|gemini-2.5-pro|1.25|10',
  'ollama|qwen2.5:14b-instruct|0|0',
  'ollama|llama3.3:70b|0|0',
];

function parseDefaultRate(spec: string): ModelRateEntry {
  const [provider, model, inUsd, outUsd] = spec.split('|') as [ByokProviderId, string, string, string];
  return makeDefaultRate(provider, model, Number(inUsd), Number(outUsd));
}

/** Default editable rate table covering all 6 BYOK providers across Tiers 1-3. */
export const DEFAULT_BYOK_RATES: readonly ModelRateEntry[] = DEFAULT_RATE_SPECS.map(parseDefaultRate);

function rateKey(provider: ByokProviderId, model: string): string {
  return `${provider}::${model.trim().toLowerCase()}`;
}

function ratesPath(dataDir: string): string {
  return join(ensureSafeDir(dataDir), '.sovereign', 'byok-rates.json');
}

function validateRateEntry(entry: ModelRateEntry): ModelRateEntry {
  if (!VALID_BYOK_PROVIDERS.has(entry.provider)) {
    fail('INVALID_INPUT', `Unsupported BYOK provider: ${entry.provider}`);
  }
  assertSafeKey(entry.model, 'model');
  const inputMicro = Math.round(assertFiniteNonNeg(entry.inputMicroCentsPer1M, 'inputMicroCentsPer1M'));
  const outputMicro = Math.round(assertFiniteNonNeg(entry.outputMicroCentsPer1M, 'outputMicroCentsPer1M'));
  const cachedMicro = Math.round(assertFiniteNonNeg(entry.cachedInputMicroCentsPer1M, 'cachedInputMicroCentsPer1M'));
  return {
    provider: entry.provider,
    model: entry.model.trim(),
    inputMicroCentsPer1M: inputMicro,
    outputMicroCentsPer1M: outputMicro,
    cachedInputMicroCentsPer1M: cachedMicro,
    updatedAt: entry.updatedAt || new Date().toISOString(),
  };
}

/** Editable local micro-cent rate table backed by Map (FM-026) and optional atomic persistence. */
export class LocalRateTable {
  private readonly entries = new Map<string, ModelRateEntry>();
  private readonly dataDir: string | null;

  constructor(dataDir?: string, initialRates: readonly ModelRateEntry[] = DEFAULT_BYOK_RATES) {
    this.dataDir = dataDir ?? null;
    for (const rate of initialRates) {
      const valid = validateRateEntry(rate);
      this.entries.set(rateKey(valid.provider, valid.model), valid);
    }
    if (this.dataDir !== null) this.loadOverrides(this.dataDir);
  }

  private loadOverrides(dataDir: string): void {
    const raw = readJsonFileOrNull(ratesPath(dataDir));
    if (!Array.isArray(raw)) return;
    for (const item of raw) {
      if (item !== null && typeof item === 'object') {
        const valid = validateRateEntry(item as ModelRateEntry);
        this.entries.set(rateKey(valid.provider, valid.model), valid);
      }
    }
  }

  /** Lists all configured model rate entries sorted by provider and model. */
  listRates(): ModelRateEntry[] {
    return [...this.entries.values()].sort((a, b) =>
      a.provider === b.provider ? a.model.localeCompare(b.model) : a.provider.localeCompare(b.provider),
    );
  }

  /** Looks up the rate for a provider/model pair, falling back to provider's first entry if unlisted. */
  getRate(provider: ByokProviderId, model: string): ModelRateEntry {
    const exact = this.entries.get(rateKey(provider, model));
    if (exact !== undefined) return exact;
    for (const entry of this.entries.values()) {
      if (entry.provider === provider) return entry;
    }
    return makeDefaultRate(provider, model, 0, 0);
  }

  /** Updates or inserts a model rate entry and persists atomically when dataDir is bound. */
  setRate(entry: Omit<ModelRateEntry, 'updatedAt'> & { readonly updatedAt?: string }): ModelRateEntry {
    const valid = validateRateEntry({
      ...entry,
      updatedAt: entry.updatedAt ?? new Date().toISOString(),
    });
    this.entries.set(rateKey(valid.provider, valid.model), valid);
    if (this.dataDir !== null) {
      writeJsonAtomic(ratesPath(this.dataDir), this.listRates());
    }
    return valid;
  }

  /** Computes request cost, honoring provider-reported USD cost when present and finite. */
  computeCost(input: TokenCostInput): ComputedTokenCost {
    const inTok = assertFiniteNonNeg(input.inputTokens, 'inputTokens');
    const outTok = assertFiniteNonNeg(input.outputTokens, 'outputTokens');
    const cachedTok = assertFiniteNonNeg(input.cachedInputTokens ?? 0, 'cachedInputTokens');
    if (input.providerReportedCostUsd !== undefined) {
      const usd = assertFiniteNonNeg(input.providerReportedCostUsd, 'providerReportedCostUsd');
      const costMicroCents = Math.round(usd * MICRO_CENTS_PER_USD);
      const costCents = microCentsToCents(costMicroCents);
      return {
        costSource: 'provider-reported',
        costMicroCents,
        costCents,
        costUsd: centsToUsd(costCents),
        disclosure: BYOK_PROVIDER_REPORTED_DISCLOSURE,
      };
    }
    const rate = this.getRate(input.provider, input.model);
    const uncachedIn = Math.max(0, inTok - cachedTok);
    const totalMicro = Math.round(
      (uncachedIn * rate.inputMicroCentsPer1M +
        cachedTok * rate.cachedInputMicroCentsPer1M +
        outTok * rate.outputMicroCentsPer1M) /
        TOKENS_PER_MILLION,
    );
    const costCents = microCentsToCents(totalMicro);
    return {
      costSource: 'estimated',
      costMicroCents: totalMicro,
      costCents,
      costUsd: centsToUsd(costCents),
      disclosure: BYOK_COST_DISCLOSURE,
    };
  }
}
