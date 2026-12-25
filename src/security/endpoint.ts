/**
 * Provider-agnostic BYOK and local GPU/Ollama endpoint policy.
 * Enforces strict network airgap: only loopback (127.0.0.1 / ::1 / localhost) or a single
 * explicitly configured HTTPS BYOK origin is permitted. Rejects SSRF and non-finite budgets (FM-029).
 */
import { fail } from '../core/errors.ts';

/** Supported provider modes: local GPU/Ollama or provider-agnostic BYOK endpoints. */
export type LlmProviderKind = 'ollama' | 'openai-compatible' | 'anthropic' | 'custom-byok';

/** Fail-closed numeric budgets for an optional model call. */
export interface LlmBudgets {
  readonly maxTokens: number;
  readonly timeoutMs: number;
  readonly maxRetries: number;
  readonly maxCostUsd: number;
}

/** Validated provider-agnostic endpoint configuration. */
export interface LlmEndpointConfig {
  readonly provider: LlmProviderKind;
  readonly endpointUrl: string;
  readonly model: string;
  readonly allowRemoteByok: boolean;
  readonly byokEndpointOrigin?: string;
  readonly budgets: LlmBudgets;
}

/** Policy controlling which network endpoints an airgapped workflow may reach. */
export interface NetworkAirgapPolicy {
  readonly allowRemoteByok: boolean;
  readonly byokEndpointOrigin?: string;
}

const LOOPBACK_HOSTS: ReadonlySet<string> = new Set(['127.0.0.1', '::1', '[::1]', 'localhost']);
const VALID_PROVIDERS: ReadonlySet<string> = new Set([
  'ollama',
  'openai-compatible',
  'anthropic',
  'custom-byok',
]);

const IPV4_OCTET_COUNT = 4;
const IPV4_OCTET_MAX = 255;
const RFC1918_10 = 10;
const LOOPBACK_127 = 127;
const LINK_LOCAL_A = 169;
const LINK_LOCAL_B = 254;
const RFC1918_172_A = 172;
const RFC1918_172_MIN = 16;
const RFC1918_172_MAX = 31;
const RFC1918_192_A = 192;
const RFC1918_192_B = 168;
const CGNAT_A = 100;
const CGNAT_MIN = 64;
const CGNAT_MAX = 127;
const MIN_TIMEOUT_MS = 100;

const PRIVATE_IPV4_PREFIXES: readonly (readonly [number, number, number])[] = [
  [0, 0, IPV4_OCTET_MAX],
  [RFC1918_10, 0, IPV4_OCTET_MAX],
  [LOOPBACK_127, 0, IPV4_OCTET_MAX],
  [LINK_LOCAL_A, LINK_LOCAL_B, LINK_LOCAL_B],
  [RFC1918_172_A, RFC1918_172_MIN, RFC1918_172_MAX],
  [RFC1918_192_A, RFC1918_192_B, RFC1918_192_B],
  [CGNAT_A, CGNAT_MIN, CGNAT_MAX],
];

function parseIpv4Octets(host: string): readonly [number, number, number, number] | null {
  const parts = host.split('.');
  if (parts.length !== IPV4_OCTET_COUNT || !parts.every((p) => /^\d{1,3}$/.test(p))) return null;
  return [Number(parts[0]), Number(parts[1]), Number(parts[2]), Number(parts[3])] as const;
}

function isPrivateIpv4(host: string): boolean {
  const octets = parseIpv4Octets(host);
  if (octets === null) return false;
  if (octets.some((n) => n < 0 || n > IPV4_OCTET_MAX)) return true;
  const [a, b] = octets;
  return PRIVATE_IPV4_PREFIXES.some(([pA, minB, maxB]) => a === pA && b >= minB && b <= maxB);
}

function isBlockedIpv6(host: string): boolean {
  const lower = host.toLowerCase().replace(/^\[|\]$/g, '');
  if (!lower.includes(':')) return false;
  return (
    lower === '::' ||
    lower.startsWith('fc') ||
    lower.startsWith('fd') ||
    lower.startsWith('fe80') ||
    lower.startsWith('::ffff:')
  );
}

function parseUrlStrict(raw: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    fail('INVALID_INPUT', `invalid endpoint URL: "${raw}"`);
  }
  if (parsed.username !== '' || parsed.password !== '') {
    fail('INVALID_INPUT', 'endpoint URL must not embed credentials');
  }
  return parsed;
}

function validateRemoteByokUrl(parsed: URL, host: string, policy: NetworkAirgapPolicy): URL {
  if (!policy.allowRemoteByok || policy.byokEndpointOrigin === undefined) {
    fail('NOT_ALLOWED', `network airgap blocked non-loopback endpoint "${parsed.origin}"`);
  }
  if (parsed.protocol !== 'https:') {
    fail('NOT_ALLOWED', 'remote BYOK endpoint must use https');
  }
  if (isPrivateIpv4(host) || isBlockedIpv6(host)) {
    fail('NOT_ALLOWED', `remote BYOK endpoint blocked private/metadata address "${host}"`);
  }
  const allowedOrigin = parseUrlStrict(policy.byokEndpointOrigin).origin;
  if (parsed.origin !== allowedOrigin) {
    fail('NOT_ALLOWED', `endpoint origin "${parsed.origin}" does not match pinned BYOK origin "${allowedOrigin}"`);
  }
  return parsed;
}

/**
 * Validate that a URL is either a local loopback address (127.0.0.1 / ::1 / localhost)
 * or matches the single explicitly configured HTTPS BYOK origin.
 */
export function validateEndpointUrl(rawUrl: string, policy: NetworkAirgapPolicy): URL {
  const parsed = parseUrlStrict(rawUrl);
  const host = parsed.hostname.toLowerCase();
  if (!LOOPBACK_HOSTS.has(host)) return validateRemoteByokUrl(parsed, host, policy);
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    fail('INVALID_INPUT', `loopback endpoint must use http or https, got ${parsed.protocol}`);
  }
  return parsed;
}

function assertFiniteBudget(value: number, name: string, min: number): void {
  if (!Number.isFinite(value) || value < min) {
    fail('INVALID_INPUT', `budget "${name}" must be a finite number >= ${min}`);
  }
}

/** Validate fail-closed numeric budgets for an LLM call (FM-029). */
export function validateLlmBudgets(budgets: LlmBudgets): LlmBudgets {
  assertFiniteBudget(budgets.maxTokens, 'maxTokens', 1);
  assertFiniteBudget(budgets.timeoutMs, 'timeoutMs', MIN_TIMEOUT_MS);
  assertFiniteBudget(budgets.maxRetries, 'maxRetries', 0);
  assertFiniteBudget(budgets.maxCostUsd, 'maxCostUsd', 0);
  return budgets;
}

/** Validate a full provider-agnostic BYOK or local GPU/Ollama endpoint configuration. */
export function validateLlmConfig(config: LlmEndpointConfig): LlmEndpointConfig {
  if (!VALID_PROVIDERS.has(config.provider)) {
    fail('INVALID_INPUT', `unsupported LLM provider "${config.provider}"`);
  }
  if (config.model.trim() === '') {
    fail('INVALID_INPUT', 'LLM model identifier must be non-empty');
  }
  validateLlmBudgets(config.budgets);
  validateEndpointUrl(config.endpointUrl, {
    allowRemoteByok: config.allowRemoteByok,
    ...(config.byokEndpointOrigin !== undefined ? { byokEndpointOrigin: config.byokEndpointOrigin } : {}),
  });
  return config;
}
