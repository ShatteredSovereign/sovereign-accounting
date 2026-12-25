/**
 * Local-first GPU/Ollama & airgapped BYOK model routing bridge honoring sovereign-model-router.
 * Enforces src/security/endpoint.ts airgap rules (127.0.0.1 loopback or single explicitly
 * allowlisted HTTPS BYOK origin), FM-021 (audit trail of chosen model & fallback), and FM-029.
 */
import { fail } from '../core/errors.ts';
import {
  validateEndpointUrl,
  validateLlmBudgets,
  type LlmBudgets,
  type NetworkAirgapPolicy,
} from '../security/endpoint.ts';
import { tryLoadSiblingModule } from './delegation.ts';

/** Discrete routing tier from deterministic no-LLM (0) to frontier BYOK (3). */
export type SuiteModelTier = 0 | 1 | 2 | 3;

/** Supported provider kinds matching sovereign-model-router. */
export type SuiteProviderKind =
  | 'deterministic'
  | 'ollama'
  | 'openai-compatible'
  | 'anthropic'
  | 'gemini'
  | 'xai'
  | 'custom';

/** Capability tags requested by an accounting task. */
export type SuiteModelCapability =
  | 'text'
  | 'vision'
  | 'json-schema'
  | 'tool-calling'
  | 'math-accounting';

/** One routable model profile (local GPU/Ollama or allowlisted BYOK). */
export interface SuiteModelProfile {
  readonly id: string;
  readonly provider: SuiteProviderKind;
  readonly model: string;
  readonly tier: SuiteModelTier;
  readonly endpointUrl: string;
  readonly capabilities: readonly SuiteModelCapability[];
  readonly budgets: LlmBudgets;
}

/** Task routing request passed into selectModelRoute. */
export interface SuiteRouteRequest {
  readonly task: string;
  readonly requiredTier: SuiteModelTier;
  readonly requiredCapabilities: readonly SuiteModelCapability[];
  readonly allowByokFallback: boolean;
  readonly airgapPolicy: NetworkAirgapPolicy;
  readonly profiles: readonly SuiteModelProfile[];
}

/** Deterministic routing decision with full provenance and airgap verification (FM-021). */
export interface SuiteRouteDecision {
  readonly selectedProfileId: string;
  readonly provider: SuiteProviderKind;
  readonly model: string;
  readonly endpointUrl: string;
  readonly tier: SuiteModelTier;
  readonly fallbackChain: readonly string[];
  readonly airgapMode: 'local-only' | 'pinned-byok';
  readonly zeroTelemetry: true;
  readonly delegated: boolean;
  readonly reason: string;
}

const LOOPBACK_HOSTS = new Set(['127.0.0.1', '::1', '[::1]', 'localhost']);

/** Default zero-telemetry local-first profile list (deterministic + local Ollama loopback). */
export const DEFAULT_LOCAL_PROFILES: readonly SuiteModelProfile[] = [
  {
    id: 'deterministic-core',
    provider: 'deterministic',
    model: 'sovereign-rules-v1',
    tier: 0,
    endpointUrl: 'http://127.0.0.1:0',
    capabilities: ['text', 'json-schema', 'math-accounting'],
    budgets: { maxTokens: 1, timeoutMs: 1000, maxRetries: 0, maxCostUsd: 0 },
  },
  {
    id: 'local-ollama-default',
    provider: 'ollama',
    model: 'qwen2.5:14b-instruct',
    tier: 1,
    endpointUrl: 'http://127.0.0.1:11434/v1',
    capabilities: ['text', 'json-schema', 'tool-calling', 'math-accounting'],
    budgets: { maxTokens: 8192, timeoutMs: 30000, maxRetries: 1, maxCostUsd: 0 },
  },
];

function isLoopbackUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw);
    return LOOPBACK_HOSTS.has(parsed.hostname.toLowerCase());
  } catch {
    return false;
  }
}

function hasCapabilities(
  profile: SuiteModelProfile,
  required: readonly SuiteModelCapability[],
): boolean {
  return required.every((cap) => profile.capabilities.includes(cap));
}

function validateProfileAirgap(
  profile: SuiteModelProfile,
  policy: NetworkAirgapPolicy,
): 'local-only' | 'pinned-byok' {
  validateLlmBudgets(profile.budgets);
  if (profile.provider === 'deterministic') return 'local-only';
  validateEndpointUrl(profile.endpointUrl, policy);
  return isLoopbackUrl(profile.endpointUrl) ? 'local-only' : 'pinned-byok';
}

function isLocalProfile(p: SuiteModelProfile): boolean {
  return p.provider === 'deterministic' || isLoopbackUrl(p.endpointUrl);
}

function compareProfiles(a: SuiteModelProfile, b: SuiteModelProfile): number {
  const localDiff = (isLocalProfile(a) ? 0 : 1) - (isLocalProfile(b) ? 0 : 1);
  if (localDiff !== 0) return localDiff;
  const tierDiff = a.tier - b.tier;
  return tierDiff !== 0 ? tierDiff : a.id.localeCompare(b.id);
}

function rankCandidates(
  profiles: readonly SuiteModelProfile[],
  req: SuiteRouteRequest,
): SuiteModelProfile[] {
  return profiles
    .filter((p) => p.tier >= req.requiredTier && hasCapabilities(p, req.requiredCapabilities))
    .filter((p) => req.allowByokFallback || isLocalProfile(p))
    .sort(compareProfiles);
}

/**
 * Selects the lowest-tier local-first profile matching capabilities and airgap policy,
 * falling back to an explicitly allowlisted BYOK profile only when permitted.
 */
export async function selectModelRoute(req: SuiteRouteRequest): Promise<SuiteRouteDecision> {
  if (req.task.trim() === '') fail('INVALID_INPUT', 'routing task description must be non-empty');
  const candidates = rankCandidates(req.profiles, req);
  if (candidates.length === 0) {
    fail('NOT_ALLOWED', `no eligible model profile for tier ${req.requiredTier} under current airgap policy`);
  }
  const chosen = candidates[0] as SuiteModelProfile;
  const airgapMode = validateProfileAirgap(chosen, req.airgapPolicy);
  const sibling = await tryLoadSiblingModule('sovereign-model-router');
  return {
    selectedProfileId: chosen.id,
    provider: chosen.provider,
    model: chosen.model,
    endpointUrl: chosen.endpointUrl,
    tier: chosen.tier,
    fallbackChain: candidates.slice(1).map((c) => c.id),
    airgapMode,
    zeroTelemetry: true,
    delegated: sibling !== null,
    reason: `selected ${chosen.id} (tier ${chosen.tier}, ${airgapMode}) for task "${req.task}"`,
  };
}
