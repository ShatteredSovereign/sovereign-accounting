/**
 * Optional provider-agnostic AI Settings (Deterministic default, local Ollama/GPU, or BYOK)
 * and offline deterministic tool-driving chat engine.
 */
import { join } from 'node:path';
import { Books } from '../core/index.ts';
import { fail } from '../core/errors.ts';
import { evaluateIrc7216Warning, type Irc7216WarningResult } from '../compliance/attestation.ts';
import { ensureSafeDir, readJsonFileOrNull, writeJsonAtomic } from '../modules/fs-atomic.ts';
import { listModulesWithState } from '../modules/registry.ts';
import { validateEndpointUrl } from '../security/endpoint.ts';
import { answerByokHelp } from './byok-help.ts';
import { answerHelpWikiChat } from './help-chat.ts';
import { answerBooksChat } from './tool-chat.ts';

/** Supported AI configuration providers (deterministic requires zero network calls). */
export type AiProviderMode = 'deterministic' | 'ollama' | 'openai-compatible' | 'anthropic' | 'gemini';

const VALID_PROVIDERS: ReadonlySet<string> = new Set([
  'deterministic',
  'ollama',
  'openai-compatible',
  'anthropic',
  'gemini',
]);

/** Persisted AI assistant configuration (API keys are never logged or echoed back). */
export interface AiSettingsState {
  readonly schemaVersion: '1.0.0';
  readonly provider: AiProviderMode;
  readonly endpointUrl: string;
  readonly model: string;
  readonly irc7216Acknowledged: boolean;
  readonly updatedAt: string;
}

/** Public view of AI settings enriched with live IRC § 7216 warning evaluation. */
export interface AiSettingsView extends AiSettingsState {
  readonly irc7216: Irc7216WarningResult;
}

function settingsPath(dataDir: string): string {
  return join(ensureSafeDir(dataDir), '.sovereign', 'ai-settings.json');
}

/** Loads persisted AI settings, defaulting to 100% deterministic offline mode. */
export function loadAiSettings(dataDir: string): AiSettingsView {
  const persisted = readJsonFileOrNull(settingsPath(dataDir)) as AiSettingsState | null;
  const base: AiSettingsState = persisted ?? {
    schemaVersion: '1.0.0',
    provider: 'deterministic',
    endpointUrl: '',
    model: '',
    irc7216Acknowledged: false,
    updatedAt: new Date().toISOString(),
  };
  return { ...base, irc7216: evaluateIrc7216Warning(base.provider, base.endpointUrl) };
}

/** Input for updating optional AI assistant settings. */
export interface UpdateAiSettingsInput {
  readonly provider: AiProviderMode;
  readonly endpointUrl?: string;
  readonly model?: string;
  readonly irc7216Acknowledged?: boolean;
}

function validateConfiguredEndpoint(provider: AiProviderMode, endpointUrl: string, isRemote: boolean): void {
  if (provider === 'deterministic' || endpointUrl.length === 0) return;
  const origin = isRemote ? new URL(endpointUrl).origin : undefined;
  validateEndpointUrl(endpointUrl, {
    allowRemoteByok: isRemote,
    ...(origin === undefined ? {} : { byokEndpointOrigin: origin }),
  });
}

/** Validates and persists optional AI settings, enforcing airgap and IRC § 7216 rules. */
export function saveAiSettings(dataDir: string, input: UpdateAiSettingsInput): AiSettingsView {
  if (!VALID_PROVIDERS.has(input.provider)) {
    fail('INVALID_INPUT', `Unsupported AI provider: ${input.provider}`);
  }
  const endpointUrl = (input.endpointUrl ?? '').trim();
  const irc7216 = evaluateIrc7216Warning(input.provider, endpointUrl);
  validateConfiguredEndpoint(input.provider, endpointUrl, irc7216.requiresWarning);
  if (irc7216.requiresWarning && input.irc7216Acknowledged !== true) {
    fail('NOT_ALLOWED', 'You must acknowledge the IRC § 7216 disclosure warning before saving a remote cloud BYOK endpoint');
  }
  const next: AiSettingsState = {
    schemaVersion: '1.0.0',
    provider: input.provider,
    endpointUrl,
    model: (input.model ?? '').trim(),
    irc7216Acknowledged: Boolean(input.irc7216Acknowledged),
    updatedAt: new Date().toISOString(),
  };
  writeJsonAtomic(settingsPath(dataDir), next);
  return { ...next, irc7216 };
}

/** Structured response from the optional tool-driving chat drawer. */
export interface ToolChatReply {
  readonly mode: 'deterministic';
  readonly toolCalled: string;
  readonly reply: string;
  readonly helpHref?: string;
}

function answerOfflineHelp(prompt: string): ToolChatReply | null {
  const byokHelp = answerByokHelp(prompt);
  if (byokHelp !== null) {
    return { mode: 'deterministic', toolCalled: 'assistant.byokHelp', reply: byokHelp };
  }
  const wikiHelp = answerHelpWikiChat(prompt);
  if (wikiHelp === null) return null;
  return {
    mode: 'deterministic',
    toolCalled: wikiHelp.toolCalled,
    reply: wikiHelp.reply,
    helpHref: wikiHelp.helpHref,
  };
}

/**
 * Deterministic offline tool-driving chat engine.
 * Answers workspace questions by calling real engine APIs without any network or LLM call.
 */
export function runDeterministicToolChat(
  prompt: string,
  context: { readonly dataDir: string; readonly activeBooksPath: string | null },
): ToolChatReply {
  const offlineHelp = answerOfflineHelp(prompt);
  if (offlineHelp !== null) return offlineHelp;
  const lower = prompt.trim().toLowerCase();
  if (lower.includes('module')) {
    const mods = listModulesWithState(context.dataDir);
    const active = mods.filter((m) => m.enabled).map((m) => m.name).join(', ');
    return { mode: 'deterministic', toolCalled: 'modules.list', reply: `Enabled modules: ${active}.` };
  }
  if (context.activeBooksPath === null) {
    return {
      mode: 'deterministic',
      toolCalled: 'workspace.status',
      reply: 'No active company books open yet. Run Guided Setup or select a company from the top bar.',
    };
  }
  const books = Books.open(context.activeBooksPath);
  try {
    const answered = answerBooksChat(prompt, books);
    if (answered !== null) {
      return { mode: 'deterministic', toolCalled: answered.toolCalled, reply: answered.reply };
    }
    const st = books.status();
    return {
      mode: 'deterministic',
      toolCalled: 'books.status',
      reply: `Active books verified: ${String(books.verify().ok)}. Posted entries: ${st.entries}, open proposals: ${st.openProposals}, accounts: ${st.accounts}.`,
    };
  } finally {
    books.close();
  }
}
