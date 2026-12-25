/**
 * Entity-specific Engagement, Credits & Elections Checklist evaluator and sign-off binder
 * (sovereign.checklists.v1). Deterministic ledger-driven triggers with preparer/reviewer
 * sign-offs persisted into the workpaper binder and carried into sovereign.tax-handoff.v1.
 */
import type { Books } from '../core/books.ts';
import type { TrialBalance } from '../core/reports.ts';
import { canonicalize, type Json } from '../core/canonical.ts';
import { fail } from '../core/errors.ts';
import { buildIncomeStatement } from '../core/financial-statements.ts';
import { sha256, toHex } from '../core/hash.ts';
import type { TaxHandoffChecklistItem } from '../export/tax-handoff.ts';
import {
  CHECKLIST_CATALOG,
  CHECKLIST_ENTITY_TYPES,
  type ChecklistCategory,
  type ChecklistEntityType,
  type ChecklistTemplateItem,
  type ChecklistTriggerRule,
} from './checklist-catalog.ts';

/** Versioned schema identifier for persisted checklist sign-off binders. */
export const CHECKLIST_BINDER_SCHEMA_VERSION = 'sovereign.checklists.v1' as const;

/** Allowed preparer/reviewer sign-off responses for each checklist item. */
export type ChecklistSignoffAnswer = 'yes' | 'no' | 'na' | 'needs-client-info';

/** One evaluated checklist item with ledger trigger state and sign-off audit fields. */
export interface EvaluatedChecklistItem {
  readonly id: string;
  readonly category: ChecklistCategory;
  readonly title: string;
  readonly citation: string;
  readonly prompt: string;
  readonly triggered: boolean;
  readonly triggerReason: string;
  readonly answer: ChecklistSignoffAnswer | null;
  readonly preparer: string | null;
  readonly reviewer: string | null;
  readonly signedAt: string | null;
  readonly notes: string;
}

/** Complete integrity-hashed checklist sign-off binder for an engagement. */
export interface ChecklistBinder {
  readonly schemaVersion: typeof CHECKLIST_BINDER_SCHEMA_VERSION;
  readonly entityType: ChecklistEntityType;
  readonly booksName: string;
  readonly headHash: string;
  readonly taxYear: number;
  readonly evaluatedAt: string;
  readonly items: readonly EvaluatedChecklistItem[];
  readonly binderSha256: string;
}

const VALID_ENTITIES: ReadonlySet<string> = new Set(CHECKLIST_ENTITY_TYPES);
const VALID_ANSWERS: ReadonlySet<string> = new Set(['yes', 'no', 'na', 'needs-client-info']);

/** Lists all supported checklist entity types. */
export function listChecklistEntityTypes(): readonly ChecklistEntityType[] {
  return CHECKLIST_ENTITY_TYPES;
}

/** Returns all built-in checklist template items for the requested entity type. */
export function getChecklistTemplate(entityType: string): readonly ChecklistTemplateItem[] {
  if (!VALID_ENTITIES.has(entityType)) {
    fail('INVALID_INPUT', `unknown checklist entity type: "${entityType}"`);
  }
  const typed = entityType as ChecklistEntityType;
  return CHECKLIST_CATALOG.filter((item) => item.entities.includes(typed));
}

function hasAccountMatching(tb: TrialBalance, pattern: RegExp): boolean {
  return tb.rows.some((r) => r.balanceCents !== 0n && pattern.test(r.name));
}

type TriggerEvalFn = (tb: TrialBalance, netIncomeCents: bigint) => { readonly triggered: boolean; readonly reason: string };

const TRIGGER_EVALUATORS: ReadonlyMap<ChecklistTriggerRule, TriggerEvalFn> = new Map<ChecklistTriggerRule, TriggerEvalFn>([
  ['always', () => ({ triggered: true, reason: 'mandatory annual review item' })],
  [
    'has-revenue',
    (tb) => {
      const hit = tb.rows.some((r) => r.class === 'R' && r.balanceCents !== 0n);
      return { triggered: hit, reason: hit ? 'non-zero revenue accounts present in trial balance' : 'no revenue activity posted' };
    },
  ],
  [
    'has-fixed-assets',
    (tb) => {
      const hit = hasAccountMatching(tb, /equipment|fixed asset|vehicle|property|machinery|computer/i);
      return { triggered: hit, reason: hit ? 'fixed-asset accounts detected in trial balance' : 'no fixed-asset accounts detected' };
    },
  ],
  [
    'has-payroll',
    (tb) => {
      const hit = hasAccountMatching(tb, /payroll|wage|salary|officer/i);
      return { triggered: hit, reason: hit ? 'payroll/compensation accounts detected' : 'no payroll accounts detected' };
    },
  ],
  [
    'has-distributions',
    (tb) => {
      const hit = hasAccountMatching(tb, /distribution|draw|dividend|shareholder/i);
      return { triggered: hit, reason: hit ? 'owner distribution/draw accounts detected' : 'standard officer-comp check' };
    },
  ],
  [
    'has-rd-software',
    (tb) => {
      const hit = hasAccountMatching(tb, /research|r&d|software|engineering|development/i);
      return { triggered: hit, reason: hit ? 'R&D/software development expense detected' : 'no R&D/software accounts detected' };
    },
  ],
  [
    'has-net-loss',
    (_tb, netIncomeCents) => {
      const isLoss = netIncomeCents < 0n;
      return { triggered: isLoss, reason: isLoss ? 'current-period net loss detected (review NOL/carryforward)' : 'standard safe-harbor & carryforward check' };
    },
  ],
]);

function evaluateTrigger(
  rule: ChecklistTriggerRule,
  tb: TrialBalance,
  netIncomeCents: bigint,
): { readonly triggered: boolean; readonly reason: string } {
  const fn = TRIGGER_EVALUATORS.get(rule);
  return fn === undefined ? { triggered: true, reason: 'standard review item' } : fn(tb, netIncomeCents);
}

function computeBinderDigest(body: Omit<ChecklistBinder, 'binderSha256'>): string {
  const payload = JSON.parse(JSON.stringify(body)) as Json;
  return toHex(sha256(canonicalize(payload)));
}

/** Evaluates an entity-specific checklist against open Books using deterministic ledger triggers. */
export function evaluateEntityChecklist(
  books: Books,
  entityType: ChecklistEntityType,
  options: { readonly taxYear?: number; readonly asOf?: string; readonly evaluatedAt?: string } = {},
): ChecklistBinder {
  const template = getChecklistTemplate(entityType);
  const status = books.status();
  const tb = books.trialBalance(options.asOf === undefined ? {} : { asOf: options.asOf });
  const netIncomeCents = buildIncomeStatement(tb).netIncomeCents;
  const items: EvaluatedChecklistItem[] = template.map((t) => {
    const trig = evaluateTrigger(t.triggerRule, tb, netIncomeCents);
    return {
      id: t.id,
      category: t.category,
      title: t.title,
      citation: t.citation,
      prompt: t.prompt,
      triggered: trig.triggered,
      triggerReason: trig.reason,
      answer: null,
      preparer: null,
      reviewer: null,
      signedAt: null,
      notes: '',
    };
  });
  const body: Omit<ChecklistBinder, 'binderSha256'> = {
    schemaVersion: CHECKLIST_BINDER_SCHEMA_VERSION,
    entityType,
    booksName: status.name,
    headHash: status.head.hash,
    taxYear: options.taxYear ?? new Date().getUTCFullYear(),
    evaluatedAt: options.evaluatedAt ?? new Date().toISOString(),
    items,
  };
  return { ...body, binderSha256: computeBinderDigest(body) };
}

/** Input payload for recording a preparer or reviewer checklist sign-off. */
export interface ChecklistSignoffInput {
  readonly itemId: string;
  readonly answer: ChecklistSignoffAnswer;
  readonly actor: string;
  readonly role: 'preparer' | 'reviewer';
  readonly notes?: string;
  readonly signedAt?: string;
}

function applySignoffToItem(
  item: EvaluatedChecklistItem,
  input: ChecklistSignoffInput,
  timestamp: string,
): EvaluatedChecklistItem {
  if (item.id !== input.itemId) return item;
  return {
    ...item,
    answer: input.answer,
    preparer: input.role === 'preparer' ? input.actor : item.preparer,
    reviewer: input.role === 'reviewer' ? input.actor : item.reviewer,
    signedAt: timestamp,
    notes: input.notes ?? item.notes,
  };
}

/** Records a preparer or reviewer sign-off on one checklist item, returning a re-hashed binder. */
export function recordChecklistSignoff(binder: ChecklistBinder, input: ChecklistSignoffInput): ChecklistBinder {
  if (!VALID_ANSWERS.has(input.answer)) fail('INVALID_INPUT', `invalid checklist answer: "${input.answer}"`);
  if (!binder.items.some((i) => i.id === input.itemId)) fail('NOT_FOUND', `checklist item not found: "${input.itemId}"`);
  const timestamp = input.signedAt ?? new Date().toISOString();
  const items = binder.items.map((item) => applySignoffToItem(item, input, timestamp));
  const body: Omit<ChecklistBinder, 'binderSha256'> = {
    schemaVersion: binder.schemaVersion,
    entityType: binder.entityType,
    booksName: binder.booksName,
    headHash: binder.headHash,
    taxYear: binder.taxYear,
    evaluatedAt: binder.evaluatedAt,
    items,
  };
  return { ...body, binderSha256: computeBinderDigest(body) };
}

/** Verifies the canonical SHA-256 integrity digest of a ChecklistBinder. */
export function verifyChecklistBinderIntegrity(binder: ChecklistBinder): boolean {
  const { binderSha256, ...body } = binder;
  return computeBinderDigest(body) === binderSha256;
}

/** Projects a ChecklistBinder into the compact summary array carried by sovereign.tax-handoff.v1. */
export function toTaxHandoffChecklistSummary(binder: ChecklistBinder): readonly TaxHandoffChecklistItem[] {
  return binder.items.map((i) => ({
    id: i.id,
    title: i.title,
    citation: i.citation,
    triggered: i.triggered,
    answer: i.answer,
    preparer: i.preparer,
    reviewer: i.reviewer,
  }));
}
