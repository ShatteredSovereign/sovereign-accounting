/**
 * Assurance Engagement Profiles (AR-C 80 Compilation, AR-C 90 Review, AU-C Audit),
 * materiality threshold validation, procedure checklists, and KG decision recording.
 */
import { fail } from '../core/errors.ts';
import { assertCents } from '../core/money.ts';
import type { ClientKnowledgeGraph } from '../kg/workspace.ts';
import {
  ASSURANCE_PROFILE_KINDS,
  type AssuranceEngagementProfile,
  type AssuranceLetterStatus,
  type AssuranceProcedureItem,
  type AssuranceProfileKind,
  type AssuranceStandardCode,
  type MaterialityThresholds,
} from './types.ts';

const MIN_YEAR = 1900;
const MAX_YEAR = 2200;

const STANDARD_MAP: ReadonlyMap<AssuranceProfileKind, AssuranceStandardCode> = new Map([
  ['compilation', 'AR-C 80'],
  ['review', 'AR-C 90'],
  ['audit', 'AU-C'],
]);

const PROCEDURE_TEMPLATES: ReadonlyMap<AssuranceProfileKind, readonly Omit<AssuranceProcedureItem, 'status'>[]> = new Map([
  [
    'compilation',
    [
      { id: 'comp-1', standardRef: 'AR-C 80.10', title: 'Obtain signed compilation engagement letter', required: true },
      { id: 'comp-2', standardRef: 'AR-C 80.13', title: 'Read financial statements for obvious material misstatements', required: true },
      { id: 'comp-3', standardRef: 'AR-C 80.17', title: 'Disclose lack of independence in compilation report if applicable', required: true },
      { id: 'comp-4', standardRef: 'AR-C 80.26', title: 'Issue AR-C 80 compilation report with no assurance disclaimer', required: true },
    ],
  ],
  [
    'review',
    [
      { id: 'rev-1', standardRef: 'AR-C 90.11', title: 'Verify CPA independence and signed review engagement letter', required: true },
      { id: 'rev-2', standardRef: 'AR-C 90.19', title: 'Perform analytical procedures and develop expectations', required: true },
      { id: 'rev-3', standardRef: 'AR-C 90.22', title: 'Make inquiries of management on accounting policies and fraud', required: true },
      { id: 'rev-4', standardRef: 'AR-C 90.34', title: 'Obtain signed management representation letter', required: true },
      { id: 'rev-5', standardRef: 'AR-C 90.39', title: 'Evaluate uncorrected misstatements and issue AR-C 90 review report', required: true },
    ],
  ],
  [
    'audit',
    [
      { id: 'aud-1', standardRef: 'AU-C 210', title: 'Confirm independence and signed audit engagement letter', required: true },
      { id: 'aud-2', standardRef: 'AU-C 315/320', title: 'Assess risks of material misstatement and document materiality', required: true },
      { id: 'aud-3', standardRef: 'AU-C 330/500', title: 'Execute substantive tests and inspect sufficient audit evidence', required: true },
      { id: 'aud-4', standardRef: 'AU-C 450', title: 'Accumulate and evaluate Summary of Uncorrected Misstatements (SUM)', required: true },
      { id: 'aud-5', standardRef: 'AU-C 580', title: 'Obtain signed management representation letter', required: true },
      { id: 'aud-6', standardRef: 'AU-C 700', title: 'Complete partner sign-off and issue independent auditor report', required: true },
    ],
  ],
]);

/** Validates an assurance engagement profile kind. */
export function assertProfileKind(raw: string): AssuranceProfileKind {
  if (!(ASSURANCE_PROFILE_KINDS as readonly string[]).includes(raw)) {
    fail('INVALID_INPUT', `Assurance profile must be compilation, review, or audit (got: ${raw})`);
  }
  return raw as AssuranceProfileKind;
}

/** Validates an engagement calendar/fiscal year. */
export function assertEngagementYear(year: number): number {
  if (!Number.isInteger(year) || year < MIN_YEAR || year > MAX_YEAR) {
    fail('INVALID_INPUT', `engagementYear must be an integer between ${MIN_YEAR} and ${MAX_YEAR}`);
  }
  return year;
}

/** Validates materiality thresholds (strictly positive overall & performance, non-negative trivial, monotonic). */
export function validateMateriality(m: MaterialityThresholds): MaterialityThresholds {
  assertCents(m.overallMaterialityCents, 'overallMaterialityCents');
  assertCents(m.performanceMaterialityCents, 'performanceMaterialityCents');
  assertCents(m.trivialThresholdCents, 'trivialThresholdCents');
  if (m.overallMaterialityCents <= 0n) {
    fail('INVALID_INPUT', 'overallMaterialityCents must be > 0');
  }
  if (m.performanceMaterialityCents <= 0n) {
    fail('INVALID_INPUT', 'performanceMaterialityCents must be > 0');
  }
  if (m.trivialThresholdCents < 0n) {
    fail('INVALID_INPUT', 'trivialThresholdCents must be >= 0');
  }
  if (m.performanceMaterialityCents > m.overallMaterialityCents) {
    fail('INVALID_INPUT', 'performanceMaterialityCents cannot exceed overallMaterialityCents');
  }
  if (m.trivialThresholdCents > m.performanceMaterialityCents) {
    fail('INVALID_INPUT', 'trivialThresholdCents cannot exceed performanceMaterialityCents');
  }
  return m;
}

function buildDefaultLetters(kind: AssuranceProfileKind): AssuranceLetterStatus[] {
  return [
    { kind: 'engagement', required: true, status: 'pending' },
    { kind: 'independence', required: kind !== 'compilation', status: 'pending' },
    { kind: 'representation', required: kind !== 'compilation', status: 'pending' },
  ];
}

/** Creates a tailored AssuranceEngagementProfile with standard procedures and letter tracking. */
export function createAssuranceProfile(input: {
  readonly clientId: string;
  readonly engagementYear: number;
  readonly kind: AssuranceProfileKind;
  readonly materiality: MaterialityThresholds;
  readonly now?: string;
}): AssuranceEngagementProfile {
  const clientId = input.clientId.trim();
  if (clientId === '') fail('INVALID_INPUT', 'clientId must be non-empty');
  const engagementYear = assertEngagementYear(input.engagementYear);
  const kind = assertProfileKind(input.kind);
  const materiality = validateMateriality(input.materiality);
  const standardCode = STANDARD_MAP.get(kind) ?? 'AU-C';
  const templates = PROCEDURE_TEMPLATES.get(kind) ?? [];
  return {
    clientId,
    engagementYear,
    kind,
    standardCode,
    materiality,
    procedures: templates.map((t) => ({ ...t, status: 'open' })),
    letters: buildDefaultLetters(kind),
    signoffGates: {},
    updatedAt: input.now ?? new Date().toISOString(),
  };
}

/** Updates one procedure item's completion status on an engagement profile. */
function applyProcedureUpdate(
  item: AssuranceProcedureItem,
  update: { readonly status: 'open' | 'completed' | 'na'; readonly actor: string; readonly notes?: string },
  now: string,
): AssuranceProcedureItem {
  const nextNotes = update.notes ?? item.notes;
  return {
    id: item.id,
    standardRef: item.standardRef,
    title: item.title,
    required: item.required,
    status: update.status,
    ...(update.status !== 'open' ? { completedBy: update.actor, completedAt: now } : {}),
    ...(nextNotes !== undefined ? { notes: nextNotes } : {}),
  };
}

/** Updates one procedure item's completion status on an engagement profile. */
export function updateProcedureStatus(
  profile: AssuranceEngagementProfile,
  procedureId: string,
  update: { readonly status: 'open' | 'completed' | 'na'; readonly actor: string; readonly notes?: string },
): AssuranceEngagementProfile {
  if (!profile.procedures.some((p) => p.id === procedureId)) {
    fail('NOT_FOUND', `Procedure '${procedureId}' not found on engagement profile`);
  }
  const now = new Date().toISOString();
  const procedures = profile.procedures.map((p) => (p.id === procedureId ? applyProcedureUpdate(p, update, now) : p));
  return { ...profile, procedures, updatedAt: now };
}

/** Marks an engagement, independence, or representation letter as signed. */
export function signAssuranceLetter(
  profile: AssuranceEngagementProfile,
  letterKind: AssuranceLetterStatus['kind'],
  signer: string,
): AssuranceEngagementProfile {
  const cleanSigner = signer.trim();
  if (cleanSigner === '') fail('INVALID_INPUT', 'signer must be non-empty');
  const now = new Date().toISOString();
  const letters = profile.letters.map((l) =>
    l.kind === letterKind ? { ...l, status: 'signed' as const, signedBy: cleanSigner, signedAt: now } : l,
  );
  return { ...profile, letters, updatedAt: now };
}

/** Records assurance profile & materiality decisions into the client Knowledge Graph. */
export function recordMaterialityDecisionToKg(
  kg: ClientKnowledgeGraph,
  profile: AssuranceEngagementProfile,
  actor = 'cpa',
): void {
  const id = `decision:assurance:${profile.engagementYear}:${profile.kind}`;
  if (kg.authored.getNode(id) !== null) return;
  kg.recordNode({
    id,
    actor,
    nodeType: 'decision',
    title: `Assurance profile ${profile.standardCode} (${profile.kind}) for FY${profile.engagementYear}`,
    body: `Overall materiality: ${profile.materiality.overallMaterialityCents.toString()} cents; Performance materiality: ${profile.materiality.performanceMaterialityCents.toString()} cents; Trivial threshold: ${profile.materiality.trivialThresholdCents.toString()} cents.`,
    ref: `assurance:${profile.engagementYear}`,
    metadata: {
      engagementYear: String(profile.engagementYear),
      kind: profile.kind,
      standardCode: profile.standardCode,
    },
  });
}
