/**
 * Persisted BYOK runtime configuration and IRC § 7216 cloud disclosure validation.
 * API keys are intentionally excluded from persisted state and held in session memory only.
 */
import { join } from 'node:path';
import { evaluateIrc7216Warning, type Irc7216WarningResult } from '../../compliance/attestation.ts';
import { fail } from '../../core/errors.ts';
import { ensureSafeDir, readJsonFileOrNull, writeJsonAtomic } from '../../modules/fs-atomic.ts';
import { DEFAULT_DAILY_CAP_CENTS, DEFAULT_SESSION_CAP_CENTS } from './budget-guard.ts';
import {
  DEFAULT_BYOK_ENDPOINTS,
  DEFAULT_TIER_MODELS,
  resolveIntentRoute,
  type ProviderTierModels,
} from './intent-routing.ts';
import {
  VALID_BYOK_PROVIDERS,
  assertFiniteNonNeg,
  type ByokRuntimeProvider,
} from './rate-table.ts';

/** Persisted BYOK runtime configuration (API keys are NEVER written to disk). */
export interface ByokConfigState {
  readonly schemaVersion: '1.0.0';
  readonly provider: ByokRuntimeProvider;
  readonly endpointUrl: string;
  readonly tier1Model: string;
  readonly tier2Model: string;
  readonly tier3Model: string;
  readonly sessionCapCents: number;
  readonly dailyCapCents: number;
  readonly irc7216Acknowledged: boolean;
  readonly updatedAt: string;
}

/** Public view of BYOK config enriched with live IRC § 7216 status and key-present flag. */
export interface ByokConfigView extends ByokConfigState {
  readonly apiKeyConfigured: boolean;
  readonly irc7216: Irc7216WarningResult;
}

/** Input for updating BYOK configuration and optional in-memory session API key. */
export interface UpdateByokConfigInput {
  readonly provider: ByokRuntimeProvider;
  readonly endpointUrl?: string;
  readonly tier1Model?: string;
  readonly tier2Model?: string;
  readonly tier3Model?: string;
  readonly sessionCapCents?: number;
  readonly dailyCapCents?: number;
  readonly apiKey?: string;
  readonly irc7216Acknowledged?: boolean;
}

function configPath(dataDir: string): string {
  return join(ensureSafeDir(dataDir), '.sovereign', 'byok-config.json');
}

function isValidRuntimeProvider(raw: string): raw is ByokRuntimeProvider {
  return raw === 'deterministic' || VALID_BYOK_PROVIDERS.has(raw);
}

function defaultModelsFor(provider: ByokRuntimeProvider): ProviderTierModels {
  if (provider === 'deterministic') return { tier1: '', tier2: '', tier3: '' };
  return DEFAULT_TIER_MODELS.get(provider) ?? { tier1: '', tier2: '', tier3: '' };
}

/** Resolves the active endpoint URL for a provider, falling back to official defaults. */
export function resolveRawEndpoint(provider: ByokRuntimeProvider, raw?: string): string {
  const trimmed = (raw ?? '').trim();
  if (trimmed.length > 0) return trimmed;
  return provider === 'deterministic' ? '' : (DEFAULT_BYOK_ENDPOINTS.get(provider) ?? '');
}

/** Loads persisted BYOK config from disk, defaulting to offline deterministic mode. */
export function loadByokConfig(dataDir: string): ByokConfigState {
  const persisted = readJsonFileOrNull(configPath(dataDir)) as ByokConfigState | null;
  if (persisted !== null) return persisted;
  return {
    schemaVersion: '1.0.0',
    provider: 'deterministic',
    endpointUrl: '',
    tier1Model: '',
    tier2Model: '',
    tier3Model: '',
    sessionCapCents: DEFAULT_SESSION_CAP_CENTS,
    dailyCapCents: DEFAULT_DAILY_CAP_CENTS,
    irc7216Acknowledged: false,
    updatedAt: new Date().toISOString(),
  };
}

/** Builds a public BYOK config view with live IRC § 7216 evaluation and key-configured flag. */
export function buildConfigView(state: ByokConfigState, hasApiKey: boolean): ByokConfigView {
  const endpoint = resolveRawEndpoint(state.provider, state.endpointUrl);
  return {
    ...state,
    apiKeyConfigured: hasApiKey,
    irc7216: evaluateIrc7216Warning(state.provider, endpoint),
  };
}

function pickModelOrDefault(raw: string | undefined, fallback: string): string {
  const trimmed = (raw ?? '').trim();
  return trimmed.length > 0 ? trimmed : fallback;
}

function assertProviderAndEndpoint(input: UpdateByokConfigInput, rawEndpoint: string): void {
  const irc7216 = evaluateIrc7216Warning(input.provider, rawEndpoint);
  if (irc7216.requiresWarning && input.irc7216Acknowledged !== true) {
    fail('NOT_ALLOWED', 'IRC § 7216 disclosure warning must be acknowledged before saving a remote cloud BYOK provider');
  }
  if (input.provider !== 'deterministic') {
    resolveIntentRoute({ provider: input.provider, intent: 'support-qa', endpointUrl: rawEndpoint });
  }
}

/** Validates and atomically persists an updated BYOK configuration. */
export function validateAndSaveByokConfig(
  dataDir: string,
  current: ByokConfigState,
  input: UpdateByokConfigInput,
): ByokConfigState {
  if (!isValidRuntimeProvider(input.provider)) {
    fail('INVALID_INPUT', `Unsupported BYOK provider: ${String(input.provider)}`);
  }
  const rawEndpoint = resolveRawEndpoint(input.provider, input.endpointUrl);
  assertProviderAndEndpoint(input, rawEndpoint);
  const defaults = defaultModelsFor(input.provider);
  const next: ByokConfigState = {
    schemaVersion: '1.0.0',
    provider: input.provider,
    endpointUrl: rawEndpoint,
    tier1Model: pickModelOrDefault(input.tier1Model, defaults.tier1),
    tier2Model: pickModelOrDefault(input.tier2Model, defaults.tier2),
    tier3Model: pickModelOrDefault(input.tier3Model, defaults.tier3),
    sessionCapCents: assertFiniteNonNeg(input.sessionCapCents ?? current.sessionCapCents, 'sessionCapCents'),
    dailyCapCents: assertFiniteNonNeg(input.dailyCapCents ?? current.dailyCapCents, 'dailyCapCents'),
    irc7216Acknowledged: Boolean(input.irc7216Acknowledged),
    updatedAt: new Date().toISOString(),
  };
  writeJsonAtomic(configPath(dataDir), next);
  return next;
}
