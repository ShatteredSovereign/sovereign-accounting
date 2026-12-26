/**
 * Bounded HTTP provider adapters for all 6 BYOK providers:
 * openai, openrouter, anthropic, xai, gemini, and local ollama.
 */
import { fail } from '../../core/errors.ts';
import type { ByokProviderId } from './rate-table.ts';

const DEFAULT_TIMEOUT_MS = 30_000;
const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
const MAX_ERR_EXCERPT = 200;

/** Request payload dispatched to a BYOK provider adapter. */
export interface ByokAdapterCall {
  readonly provider: ByokProviderId;
  readonly model: string;
  readonly endpointUrl: string;
  readonly apiKey: string;
  readonly systemPrompt: string;
  readonly prompt: string;
  readonly maxTokens: number;
  readonly timeoutMs?: number;
}

/** Normalized response returned by any BYOK provider adapter. */
export interface ByokAdapterResponse {
  readonly text: string;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cachedInputTokens?: number;
  readonly providerReportedCostUsd?: number;
}

/** Injectable provider adapter function (enables deterministic mock/local testing). */
export type ByokProviderAdapter = (call: ByokAdapterCall) => Promise<ByokAdapterResponse>;

function isRecord(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function readNum(obj: unknown, key: string, fallback = 0): number {
  if (!isRecord(obj) || !Object.hasOwn(obj, key)) return fallback;
  const val = obj[key];
  return typeof val === 'number' && Number.isFinite(val) && val >= 0 ? val : fallback;
}

function readOptNum(obj: unknown, key: string): number | undefined {
  if (!isRecord(obj) || !Object.hasOwn(obj, key)) return undefined;
  const val = obj[key];
  return typeof val === 'number' && Number.isFinite(val) && val >= 0 ? val : undefined;
}

async function postJsonBounded(
  url: string,
  headers: Record<string, string>,
  body: unknown,
  timeoutMs: number,
): Promise<Record<string, unknown>> {
  const controller = new AbortController();
  const timer = setTimeout(() => { controller.abort(); }, timeoutMs);
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    const text = await res.text();
    if (Buffer.byteLength(text, 'utf8') > MAX_RESPONSE_BYTES) {
      fail('INVALID_INPUT', 'Provider response exceeded maximum allowed byte limit');
    }
    if (!res.ok) {
      fail('NOT_ALLOWED', `Provider HTTP error ${res.status}: ${text.slice(0, MAX_ERR_EXCERPT)}`);
    }
    const parsed: unknown = JSON.parse(text);
    if (!isRecord(parsed)) fail('INVALID_INPUT', 'Provider returned non-object JSON');
    return parsed;
  } finally {
    clearTimeout(timer);
  }
}

function extractOpenAiText(json: Record<string, unknown>): string {
  const choices = Array.isArray(json['choices']) ? json['choices'] : [];
  const first: unknown = choices[0];
  if (!isRecord(first) || !isRecord(first['message'])) return '';
  const content = first['message']['content'];
  return typeof content === 'string' ? content : '';
}

function parseOpenAiLikeResponse(json: Record<string, unknown>): ByokAdapterResponse {
  const usage = json['usage'];
  const details = isRecord(usage) ? usage['prompt_tokens_details'] : undefined;
  const cached = readOptNum(details, 'cached_tokens');
  const reportedUsd = readOptNum(usage, 'cost');
  return {
    text: extractOpenAiText(json),
    inputTokens: readNum(usage, 'prompt_tokens'),
    outputTokens: readNum(usage, 'completion_tokens'),
    ...(cached === undefined ? {} : { cachedInputTokens: cached }),
    ...(reportedUsd === undefined ? {} : { providerReportedCostUsd: reportedUsd }),
  };
}

async function invokeOpenAiCompatible(call: ByokAdapterCall): Promise<ByokAdapterResponse> {
  if (call.apiKey.trim().length === 0) {
    fail('NOT_ALLOWED', `API key is required for ${call.provider}`);
  }
  const headers: Record<string, string> = { Authorization: `Bearer ${call.apiKey}` };
  if (call.provider === 'openrouter') headers['X-Title'] = 'Sovereign Accounting';
  const body = {
    model: call.model,
    max_tokens: call.maxTokens,
    messages: [
      { role: 'system', content: call.systemPrompt },
      { role: 'user', content: call.prompt },
    ],
  };
  const json = await postJsonBounded(call.endpointUrl, headers, body, call.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  return parseOpenAiLikeResponse(json);
}

async function invokeAnthropic(call: ByokAdapterCall): Promise<ByokAdapterResponse> {
  if (call.apiKey.trim().length === 0) fail('NOT_ALLOWED', 'API key is required for anthropic');
  const headers = { 'x-api-key': call.apiKey, 'anthropic-version': '2023-06-01' };
  const body = {
    model: call.model,
    max_tokens: call.maxTokens,
    system: call.systemPrompt,
    messages: [{ role: 'user', content: call.prompt }],
  };
  const json = await postJsonBounded(call.endpointUrl, headers, body, call.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  const blocks = Array.isArray(json['content']) ? json['content'] : [];
  const first: unknown = blocks[0];
  const text = isRecord(first) && typeof first['text'] === 'string' ? first['text'] : '';
  const usage = json['usage'];
  const cached = readOptNum(usage, 'cache_read_input_tokens');
  return {
    text,
    inputTokens: readNum(usage, 'input_tokens'),
    outputTokens: readNum(usage, 'output_tokens'),
    ...(cached === undefined ? {} : { cachedInputTokens: cached }),
  };
}

function extractGeminiText(json: Record<string, unknown>): string {
  const cands = Array.isArray(json['candidates']) ? json['candidates'] : [];
  const first: unknown = cands[0];
  if (!isRecord(first) || !isRecord(first['content'])) return '';
  const parts = first['content']['parts'];
  const firstPart: unknown = Array.isArray(parts) ? parts[0] : undefined;
  return isRecord(firstPart) && typeof firstPart['text'] === 'string' ? firstPart['text'] : '';
}

async function invokeGemini(call: ByokAdapterCall): Promise<ByokAdapterResponse> {
  if (call.apiKey.trim().length === 0) fail('NOT_ALLOWED', 'API key is required for gemini');
  const base = call.endpointUrl.replace(/\/+$/, '');
  const url = `${base}/${encodeURIComponent(call.model)}:generateContent`;
  const body = {
    systemInstruction: { parts: [{ text: call.systemPrompt }] },
    contents: [{ role: 'user', parts: [{ text: call.prompt }] }],
    generationConfig: { maxOutputTokens: call.maxTokens },
  };
  const json = await postJsonBounded(url, { 'x-goog-api-key': call.apiKey }, body, call.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  const meta = json['usageMetadata'];
  const cached = readOptNum(meta, 'cachedContentTokenCount');
  return {
    text: extractGeminiText(json),
    inputTokens: readNum(meta, 'promptTokenCount'),
    outputTokens: readNum(meta, 'candidatesTokenCount'),
    ...(cached === undefined ? {} : { cachedInputTokens: cached }),
  };
}

async function invokeOllama(call: ByokAdapterCall): Promise<ByokAdapterResponse> {
  const body = {
    model: call.model,
    stream: false,
    messages: [
      { role: 'system', content: call.systemPrompt },
      { role: 'user', content: call.prompt },
    ],
  };
  const json = await postJsonBounded(call.endpointUrl, {}, body, call.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  const msg = isRecord(json['message']) ? json['message'] : null;
  const text = msg !== null && typeof msg['content'] === 'string' ? msg['content'] : '';
  return {
    text,
    inputTokens: readNum(json, 'prompt_eval_count'),
    outputTokens: readNum(json, 'eval_count'),
  };
}

const BUILTIN_ADAPTERS: ReadonlyMap<ByokProviderId, ByokProviderAdapter> = new Map([
  ['openai', invokeOpenAiCompatible],
  ['openrouter', invokeOpenAiCompatible],
  ['xai', invokeOpenAiCompatible],
  ['anthropic', invokeAnthropic],
  ['gemini', invokeGemini],
  ['ollama', invokeOllama],
]);

/** Dispatches a BYOK call to the appropriate built-in provider adapter. */
export async function invokeBuiltInByokProvider(call: ByokAdapterCall): Promise<ByokAdapterResponse> {
  const adapter = BUILTIN_ADAPTERS.get(call.provider);
  if (adapter === undefined) {
    fail('INVALID_INPUT', `No built-in adapter for provider: ${call.provider}`);
  }
  return adapter(call);
}
