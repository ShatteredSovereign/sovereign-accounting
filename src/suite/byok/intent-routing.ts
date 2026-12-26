/**
 * Intent-aware tiered routing for the 6-provider BYOK assistant.
 * Support-desk Q&A stays strictly capped at Tier 1 ceiling; bulk extraction and
 * complex accounting/tax analysis escalate cleanly to Tier 2/3.
 */
import { fail } from '../../core/errors.ts';
import { validateEndpointUrl } from '../../security/endpoint.ts';
import { VALID_BYOK_PROVIDERS, type ByokProviderId } from './rate-table.ts';

/** Supported accounting assistant task intents. */
export type ByokTaskIntent =
  | 'support-qa'
  | 'ledger-lookup'
  | 'categorization'
  | 'bulk-extraction'
  | 'reconciliation-analysis'
  | 'tax-research';

/** Discrete BYOK routing tiers: 1 (fast support ceiling), 2 (extraction/balanced), 3 (frontier). */
export type ByokRoutingTier = 1 | 2 | 3;

/** Tier-specific model mapping for a configured provider. */
export interface ProviderTierModels {
  readonly tier1: string;
  readonly tier2: string;
  readonly tier3: string;
}

/** Deterministic intent routing decision with tier ceiling audit trail (FM-021). */
export interface IntentRouteDecision {
  readonly intent: ByokTaskIntent;
  readonly tier: ByokRoutingTier;
  readonly tierCeiling: ByokRoutingTier;
  readonly provider: ByokProviderId;
  readonly model: string;
  readonly endpointUrl: string;
  readonly escalated: boolean;
  readonly reason: string;
}

interface IntentSpec {
  readonly targetTier: ByokRoutingTier;
  readonly ceiling: ByokRoutingTier;
  readonly label: string;
}

const INTENT_SPECS: ReadonlyMap<string, IntentSpec> = new Map<ByokTaskIntent, IntentSpec>([
  ['support-qa', { targetTier: 1, ceiling: 1, label: 'Support-desk Q&A (Tier 1 ceiling)' }],
  ['ledger-lookup', { targetTier: 1, ceiling: 1, label: 'Ledger lookup (Tier 1 ceiling)' }],
  ['categorization', { targetTier: 1, ceiling: 2, label: 'Transaction categorization' }],
  ['bulk-extraction', { targetTier: 2, ceiling: 2, label: 'Bulk document extraction' }],
  ['reconciliation-analysis', { targetTier: 2, ceiling: 3, label: 'Reconciliation analysis' }],
  ['tax-research', { targetTier: 3, ceiling: 3, label: 'Complex tax & CPA research' }],
]);

/** Default official API endpoints for all 6 supported BYOK providers. */
export const DEFAULT_BYOK_ENDPOINTS: ReadonlyMap<ByokProviderId, string> = new Map<ByokProviderId, string>([
  ['openai', 'https://api.openai.com/v1/chat/completions'],
  ['openrouter', 'https://openrouter.ai/api/v1/chat/completions'],
  ['anthropic', 'https://api.anthropic.com/v1/messages'],
  ['xai', 'https://api.x.ai/v1/chat/completions'],
  ['gemini', 'https://generativelanguage.googleapis.com/v1beta/models'],
  ['ollama', 'http://127.0.0.1:11434/api/chat'],
]);

/** Default Tier 1/2/3 model assignments for all 6 supported BYOK providers. */
export const DEFAULT_TIER_MODELS: ReadonlyMap<ByokProviderId, ProviderTierModels> = new Map<
  ByokProviderId,
  ProviderTierModels
>([
  ['openai', { tier1: 'gpt-4o-mini', tier2: 'gpt-4o', tier3: 'gpt-4o' }],
  ['openrouter', { tier1: 'openai/gpt-4o-mini', tier2: 'anthropic/claude-sonnet-4', tier3: 'anthropic/claude-sonnet-4' }],
  ['anthropic', { tier1: 'claude-3-5-haiku-latest', tier2: 'claude-sonnet-4-20250514', tier3: 'claude-sonnet-4-20250514' }],
  ['xai', { tier1: 'grok-3-mini', tier2: 'grok-3', tier3: 'grok-3' }],
  ['gemini', { tier1: 'gemini-2.5-flash', tier2: 'gemini-2.5-pro', tier3: 'gemini-2.5-pro' }],
  ['ollama', { tier1: 'qwen2.5:14b-instruct', tier2: 'qwen2.5:14b-instruct', tier3: 'llama3.3:70b' }],
]);

/** Routing parameters specifying provider, task intent, optional endpoint override, and tier models. */
export interface ResolveIntentRouteInput {
  readonly provider: ByokProviderId;
  readonly intent: ByokTaskIntent;
  readonly endpointUrl?: string;
  readonly models?: Partial<ProviderTierModels>;
  readonly escalateRequested?: boolean;
}

const TIER_1 = 1;
const TIER_2 = 2;
const TIER_3 = 3;

function pickModelForTier(models: ProviderTierModels, tier: ByokRoutingTier): string {
  if (tier === TIER_1) return models.tier1;
  if (tier === TIER_2) return models.tier2;
  return models.tier3;
}

function resolveEndpoint(provider: ByokProviderId, customEndpoint?: string): string {
  const raw = (customEndpoint ?? '').trim() || (DEFAULT_BYOK_ENDPOINTS.get(provider) ?? '');
  const isRemote = provider !== 'ollama';
  const origin = isRemote ? new URL(raw).origin : undefined;
  validateEndpointUrl(raw, {
    allowRemoteByok: isRemote,
    ...(origin === undefined ? {} : { byokEndpointOrigin: origin }),
  });
  return raw;
}

function resolveTierForSpec(spec: IntentSpec, escalateRequested?: boolean): ByokRoutingTier {
  const requested: ByokRoutingTier =
    escalateRequested === true && spec.targetTier < TIER_3 ? ((spec.targetTier + 1) as ByokRoutingTier) : spec.targetTier;
  return requested > spec.ceiling ? spec.ceiling : requested;
}

function mergeTierModels(provider: ByokProviderId, custom?: Partial<ProviderTierModels>): ProviderTierModels {
  const defaults = DEFAULT_TIER_MODELS.get(provider) as ProviderTierModels;
  return {
    tier1: custom?.tier1?.trim() || defaults.tier1,
    tier2: custom?.tier2?.trim() || defaults.tier2,
    tier3: custom?.tier3?.trim() || defaults.tier3,
  };
}

/**
 * Resolves the concrete provider, model, endpoint, and tier for a task intent.
 * Enforces the Tier 1 ceiling for support-desk Q&A even if escalation is requested.
 */
export function resolveIntentRoute(input: ResolveIntentRouteInput): IntentRouteDecision {
  if (!VALID_BYOK_PROVIDERS.has(input.provider)) {
    fail('INVALID_INPUT', `Unsupported BYOK provider: ${input.provider}`);
  }
  const spec = INTENT_SPECS.get(input.intent);
  if (spec === undefined) {
    fail('INVALID_INPUT', `Unsupported task intent: ${input.intent}`);
  }
  const tier = resolveTierForSpec(spec, input.escalateRequested);
  const model = pickModelForTier(mergeTierModels(input.provider, input.models), tier);
  const endpointUrl = resolveEndpoint(input.provider, input.endpointUrl);
  return {
    intent: input.intent,
    tier,
    tierCeiling: spec.ceiling,
    provider: input.provider,
    model,
    endpointUrl,
    escalated: tier > 1,
    reason: `${spec.label} routed to ${input.provider}/${model} (Tier ${tier}, ceiling Tier ${spec.ceiling})`,
  };
}
