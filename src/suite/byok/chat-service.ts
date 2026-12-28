/**
 * Cohesive BYOK Assistant Chat & Client Pass-Through Cost Accounting service.
 * Wires 6-provider tiered routing, editable LocalRateTable, fail-closed BudgetGuard,
 * per-client UsageCostLedger, and IRC § 7216 cloud disclosure guardrails.
 */
import { fail } from '../../core/errors.ts';
import { runDeterministicToolChat } from '../ai-settings.ts';
import { BudgetGuard, type BudgetSnapshot } from './budget-guard.ts';
import {
  buildConfigView,
  loadByokConfig,
  validateAndSaveByokConfig,
  type ByokConfigState,
  type ByokConfigView,
  type UpdateByokConfigInput,
} from './config.ts';
import { UsageCostLedger, type UsageLedgerEntry, type UsageRollup } from './cost-ledger.ts';
import {
  resolveIntentRoute,
  type ByokTaskIntent,
  type IntentRouteDecision,
} from './intent-routing.ts';
import { invokeBuiltInByokProvider, type ByokProviderAdapter } from './providers.ts';
import {
  BYOK_COST_DISCLOSURE,
  LocalRateTable,
  type ByokProviderId,
  type ComputedTokenCost,
  type ModelRateEntry,
} from './rate-table.ts';

export type { ByokConfigState, ByokConfigView, UpdateByokConfigInput };

const DEFAULT_SYSTEM_PROMPT =
  'You are Sovereign Accounting Assistant. Never fabricate ledger numbers; cite verifiable figures only.';
const DEFAULT_MAX_OUTPUT_TOKENS = 1024;
const MAX_ALLOWED_OUTPUT_TOKENS = 8192;
const CHARS_PER_TOKEN = 4;

/** Input for executing a tiered assistant chat turn. */
export interface ByokChatRequest {
  readonly prompt: string;
  readonly intent?: ByokTaskIntent;
  readonly clientId?: string;
  readonly engagementId?: string;
  readonly escalateRequested?: boolean;
  readonly maxTokens?: number;
  readonly activeBooksPath?: string | null;
}

/** Structured response returned by ByokChatService.chat(). */
export interface ByokChatResponse {
  readonly mode: 'deterministic' | 'byok';
  readonly reply: string;
  readonly route: IntentRouteDecision | null;
  readonly usage: { readonly inputTokens: number; readonly outputTokens: number; readonly cachedInputTokens: number };
  readonly cost: ComputedTokenCost;
  readonly ledgerEntry: UsageLedgerEntry;
  readonly budget: BudgetSnapshot;
  readonly disclosure: string;
}

/** Snapshot returned for UI rendering and GET /api/byok/state. */
export interface ByokServiceStateSnapshot {
  readonly config: ByokConfigView;
  readonly budget: BudgetSnapshot;
  readonly rates: readonly ModelRateEntry[];
  readonly entries: readonly UsageLedgerEntry[];
  readonly rollups: readonly UsageRollup[];
  readonly disclosure: string;
}

function estimatePreflightTokens(prompt: string, maxTokens: number): { readonly inTok: number; readonly outTok: number } {
  const inTok = Math.max(1, Math.ceil((prompt.length + DEFAULT_SYSTEM_PROMPT.length) / CHARS_PER_TOKEN));
  const outTok = Math.max(1, Math.min(maxTokens, DEFAULT_MAX_OUTPUT_TOKENS));
  return { inTok, outTok };
}

function optionalTags(request: ByokChatRequest): { readonly clientId?: string; readonly engagementId?: string } {
  return {
    ...(request.clientId === undefined ? {} : { clientId: request.clientId }),
    ...(request.engagementId === undefined ? {} : { engagementId: request.engagementId }),
  };
}

/** Stateful per-workspace BYOK assistant service. */
export class ByokChatService {
  readonly dataDir: string;
  readonly rateTable: LocalRateTable;
  readonly budgetGuard: BudgetGuard;
  readonly ledger: UsageCostLedger;
  private config: ByokConfigState;
  private apiKey = '';
  private readonly adapter: ByokProviderAdapter;

  constructor(options: {
    readonly dataDir: string;
    readonly adapter?: ByokProviderAdapter;
    readonly now?: () => number;
  }) {
    this.dataDir = options.dataDir;
    this.adapter = options.adapter ?? invokeBuiltInByokProvider;
    this.config = loadByokConfig(this.dataDir);
    this.rateTable = new LocalRateTable(this.dataDir);
    this.budgetGuard = new BudgetGuard({
      sessionCapCents: this.config.sessionCapCents,
      dailyCapCents: this.config.dailyCapCents,
      ...(options.now === undefined ? {} : { now: options.now }),
    });
    this.ledger = new UsageCostLedger(this.dataDir);
  }

  /** Returns the public config view (API key is never exposed). */
  getConfig(): ByokConfigView {
    return buildConfigView(this.config, this.apiKey.length > 0);
  }

  /** Returns the complete UI state snapshot. */
  getStateSnapshot(): ByokServiceStateSnapshot {
    return {
      config: this.getConfig(),
      budget: this.budgetGuard.getSnapshot(),
      rates: this.rateTable.listRates(),
      entries: this.ledger.list(),
      rollups: this.ledger.rollupByClient(),
      disclosure: BYOK_COST_DISCLOSURE,
    };
  }

  /** Validates and updates BYOK configuration, spend caps, and optional in-memory API key. */
  updateConfig(input: UpdateByokConfigInput): ByokConfigView {
    this.config = validateAndSaveByokConfig(this.dataDir, this.config, input);
    this.budgetGuard.updateCaps(this.config.sessionCapCents, this.config.dailyCapCents);
    if (typeof input.apiKey === 'string' && input.apiKey.trim().length > 0) {
      this.apiKey = input.apiKey.trim();
    }
    return this.getConfig();
  }

  /** Clears the in-memory API key and returns the assistant to offline deterministic mode. */
  clearApiKey(): ByokConfigView {
    this.apiKey = '';
    this.config = validateAndSaveByokConfig(this.dataDir, this.config, {
      provider: 'deterministic',
      endpointUrl: '',
      irc7216Acknowledged: false,
    });
    return this.getConfig();
  }

  /** Executes a chat turn through either deterministic offline tools or the tiered BYOK router. */
  async chat(request: ByokChatRequest): Promise<ByokChatResponse> {
    const prompt = request.prompt.trim();
    if (prompt.length === 0) fail('INVALID_INPUT', 'Chat prompt must be non-empty');
    const intent: ByokTaskIntent = request.intent ?? 'support-qa';
    if (this.config.provider === 'deterministic') {
      return this.runDeterministicTurn(prompt, intent, request);
    }
    return this.runByokTurn(prompt, intent, request, this.config.provider);
  }

  private runDeterministicTurn(prompt: string, intent: ByokTaskIntent, request: ByokChatRequest): ByokChatResponse {
    resolveIntentRoute({ provider: 'ollama', intent });
    const det = runDeterministicToolChat(prompt, {
      dataDir: this.dataDir,
      activeBooksPath: request.activeBooksPath ?? null,
    });
    const cost: ComputedTokenCost = {
      costSource: 'estimated',
      costMicroCents: 0,
      costCents: 0,
      costUsd: 0,
      disclosure: BYOK_COST_DISCLOSURE,
    };
    const ledgerEntry = this.ledger.record({
      ...optionalTags(request),
      provider: 'deterministic',
      model: `deterministic:${det.toolCalled}`,
      intent,
      tier: 0,
      inputTokens: 0,
      outputTokens: 0,
      costMicroCents: 0,
      costSource: 'estimated',
      disclosure: BYOK_COST_DISCLOSURE,
    });
    return {
      mode: 'deterministic',
      reply: det.reply,
      route: null,
      usage: { inputTokens: 0, outputTokens: 0, cachedInputTokens: 0 },
      cost,
      ledgerEntry,
      budget: this.budgetGuard.getSnapshot(),
      disclosure: BYOK_COST_DISCLOSURE,
    };
  }

  private finalizeByokTurn(
    route: IntentRouteDecision,
    request: ByokChatRequest,
    res: Awaited<ReturnType<ByokProviderAdapter>>,
  ): ByokChatResponse {
    const actualCost = this.rateTable.computeCost({
      provider: route.provider,
      model: route.model,
      inputTokens: res.inputTokens,
      outputTokens: res.outputTokens,
      ...(res.cachedInputTokens === undefined ? {} : { cachedInputTokens: res.cachedInputTokens }),
      ...(res.providerReportedCostUsd === undefined ? {} : { providerReportedCostUsd: res.providerReportedCostUsd }),
    });
    const budget = this.budgetGuard.recordSpend(actualCost.costMicroCents);
    const ledgerEntry = this.ledger.record({
      ...optionalTags(request),
      provider: route.provider,
      model: route.model,
      intent: route.intent,
      tier: route.tier,
      inputTokens: res.inputTokens,
      outputTokens: res.outputTokens,
      ...(res.cachedInputTokens === undefined ? {} : { cachedInputTokens: res.cachedInputTokens }),
      costMicroCents: actualCost.costMicroCents,
      costSource: actualCost.costSource,
      disclosure: actualCost.disclosure,
    });
    return {
      mode: 'byok',
      reply: res.text,
      route,
      usage: { inputTokens: res.inputTokens, outputTokens: res.outputTokens, cachedInputTokens: res.cachedInputTokens ?? 0 },
      cost: actualCost,
      ledgerEntry,
      budget,
      disclosure: actualCost.disclosure,
    };
  }

  private async runByokTurn(
    prompt: string,
    intent: ByokTaskIntent,
    request: ByokChatRequest,
    provider: ByokProviderId,
  ): Promise<ByokChatResponse> {
    const route = resolveIntentRoute({
      provider,
      intent,
      endpointUrl: this.config.endpointUrl,
      models: { tier1: this.config.tier1Model, tier2: this.config.tier2Model, tier3: this.config.tier3Model },
      ...(request.escalateRequested === undefined ? {} : { escalateRequested: request.escalateRequested }),
    });
    const maxTokens = Math.max(1, Math.min(request.maxTokens ?? DEFAULT_MAX_OUTPUT_TOKENS, MAX_ALLOWED_OUTPUT_TOKENS));
    const preflight = estimatePreflightTokens(prompt, maxTokens);
    const est = this.rateTable.computeCost({
      provider: route.provider,
      model: route.model,
      inputTokens: preflight.inTok,
      outputTokens: preflight.outTok,
    });
    this.budgetGuard.assertWithinBudget(est.costMicroCents);
    const res = await this.adapter({
      provider: route.provider,
      model: route.model,
      endpointUrl: route.endpointUrl,
      apiKey: this.apiKey,
      systemPrompt: DEFAULT_SYSTEM_PROMPT,
      prompt,
      maxTokens,
    });
    return this.finalizeByokTurn(route, request, res);
  }
}
