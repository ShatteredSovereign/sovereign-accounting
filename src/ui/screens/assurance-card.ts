/**
 * Assurance Engagement Profile (AR-C 80 / AR-C 90 / AU-C), Proposed vs. Unadopted JEs,
 * and AU-C 450 SUM card rendered on /firm in CPA view density.
 */
import {
  AssuranceStore,
  evaluateSum,
  type AssuranceEngagementProfile,
  type ProposedJeRecord,
  type SumEvaluation,
} from '../../assurance/index.ts';
import type { Books } from '../../core/books.ts';
import { formatMoney } from '../../core/money.ts';
import { escapeHtml, renderBadge, renderCard } from '../design-system/index.ts';
import type { UiWorkspaceSession } from '../workspace-state.ts';

function renderJeActions(je: ProposedJeRecord): string {
  if (je.status === 'proposed') {
    const id = escapeHtml(je.id);
    return `<button type="button" class="sov-btn sov-btn-primary" data-testid="btn-je-accept-${id}" data-action="assurance-je-accept" data-je-id="${id}">Accept &amp; Post</button><button type="button" class="sov-btn" data-testid="btn-je-pass-${id}" data-action="assurance-je-pass" data-je-id="${id}">Pass to SUM</button>`;
  }
  const suffix = je.postedEntryNumber !== undefined ? ` (JE-${je.postedEntryNumber})` : '';
  return `<span class="sov-metric-sub">${escapeHtml(je.status)}${suffix}</span>`;
}

function renderJeList(jes: readonly ProposedJeRecord[]): string {
  if (jes.length === 0) {
    return '<p class="sov-metric-sub" data-testid="assurance-je-empty">No proposed adjusting journal entries recorded yet.</p>';
  }
  const items = jes.map((je) =>
    `<div class="sov-row sov-mt-sm" data-testid="assurance-je-${escapeHtml(je.id)}"><span><strong>${escapeHtml(je.id)}</strong> [${escapeHtml(je.misstatementKind)}] ${escapeHtml(je.memo)}</span>${renderJeActions(je)}</div>`,
  );
  return `<div data-testid="assurance-je-list">${items.join('')}</div>`;
}

function renderProfileHeader(profile: AssuranceEngagementProfile | null): string {
  if (profile === null) {
    return '<p class="sov-metric-sub" data-testid="assurance-profile-summary">Select Compilation (AR-C 80), Review (AR-C 90), or Audit (AU-C) and set materiality thresholds.</p>';
  }
  return `<p class="sov-metric-sub" data-testid="assurance-profile-summary">FY${profile.engagementYear} ${escapeHtml(profile.standardCode)} | Overall: <strong>${escapeHtml(formatMoney(profile.materiality.overallMaterialityCents, { grouping: true }))}</strong> | Performance: <strong>${escapeHtml(formatMoney(profile.materiality.performanceMaterialityCents, { grouping: true }))}</strong> | Trivial: <strong>${escapeHtml(formatMoney(profile.materiality.trivialThresholdCents, { grouping: true }))}</strong></p>`;
}

function renderSumBlock(sum: SumEvaluation | null): string {
  if (sum === null) return '';
  return `<div class="sov-mt-sm" data-testid="assurance-sum-summary"><p class="sov-metric-sub"><strong>AU-C 450 SUM:</strong> ${escapeHtml(sum.summary)} | Rollover: ${escapeHtml(formatMoney(sum.rolloverTotalIncomeCents, { grouping: true }))} | Iron-Curtain: ${escapeHtml(formatMoney(sum.ironCurtainTotalIncomeCents, { grouping: true }))} | Items: ${sum.items.length}</p></div>`;
}

function renderProfileControls(): string {
  return [
    '<div class="sov-row">',
    '<select id="sov-ass-kind" data-testid="assurance-kind-select" class="sov-select" aria-label="Assurance profile"><option value="compilation">Compilation (AR-C 80)</option><option value="review">Review (AR-C 90)</option><option value="audit">Audit (AU-C)</option></select>',
    '<input id="sov-ass-overall" data-testid="assurance-overall-cents" class="sov-input" type="text" placeholder="Overall materiality cents" value="1000000" />',
    '<input id="sov-ass-perf" data-testid="assurance-perf-cents" class="sov-input" type="text" placeholder="Performance cents" value="750000" />',
    '<input id="sov-ass-trivial" data-testid="assurance-trivial-cents" class="sov-input" type="text" placeholder="Trivial cents" value="50000" />',
    '<button type="button" class="sov-btn sov-btn-primary" data-testid="btn-assurance-save" data-action="assurance-save-profile">Save Assurance Profile</button>',
    '</div>',
    '<div id="sov-ass-status" data-testid="assurance-status" class="sov-metric-sub sov-mt-sm" role="status"></div>',
  ].join('');
}

function resolveBadge(profile: AssuranceEngagementProfile | null, sum: SumEvaluation | null): string {
  if (profile === null) return renderBadge('Not Configured', 'warn');
  const tone = sum?.conclusion === 'material_breach' ? 'danger' : 'ok';
  return renderBadge(`${profile.standardCode} (${profile.kind})`, tone);
}

/** Renders the Assurance Engagement Profile + Proposed JEs + AU-C 450 SUM card for CPA mode on /firm. */
export function renderAssuranceCard(session: UiWorkspaceSession, books: Books): string {
  if (session.activeBooksPath === null) return '';
  const store = AssuranceStore.open(session.activeBooksPath);
  try {
    const profile = store.getProfile();
    const jes = store.listProposedJes(profile?.engagementYear);
    const sum = profile !== null ? evaluateSum(books, profile, jes) : null;
    const body = [renderProfileHeader(profile), renderProfileControls(), renderSumBlock(sum), renderJeList(jes)].join('');
    return renderCard({
      title: 'Assurance Profile, Proposed JEs & AU-C 450 SUM',
      actionsHtml: resolveBadge(profile, sum),
      bodyHtml: body,
    });
  } finally {
    store.close();
  }
}
