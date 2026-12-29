/**
 * Job & Cost Accounting summary card tucked into /firm (Standard & CPA view density).
 * Strictly CSP-safe (zero inline style= or onclick=).
 */
import { formatMoney } from '../../core/money.ts';
import { CostingStore } from '../../costing/index.ts';
import { escapeHtml, renderCard, renderDataTable } from '../design-system/index.ts';
import type { UiWorkspaceSession } from '../workspace-state.ts';

/** Renders the Job & Cost Accounting summary card on the Firm screen. */
export function renderCostingCard(session: UiWorkspaceSession): string {
  if (session.activeBooksPath === null) return '';
  const store = CostingStore.open(session.activeBooksPath);
  try {
    const summary = store.getPortfolioRealization();
    const table = renderDataTable({
      columns: [
        { label: 'Job / Engagement' },
        { label: 'Cost', numeric: true },
        { label: 'WIP', numeric: true },
        { label: 'Billed', numeric: true },
        { label: 'Margin', numeric: true },
        { label: 'Realization', numeric: true },
      ],
      rows: summary.jobs.map((j) => [
        { text: `${j.jobId} — ${j.name}` },
        { text: formatMoney(j.totalCostCents, { grouping: true }), numeric: true },
        { text: formatMoney(j.wipBalanceCents, { grouping: true }), numeric: true },
        { text: formatMoney(j.billedRevenueCents, { grouping: true }), numeric: true },
        { text: formatMoney(j.grossMarginCents, { grouping: true }), numeric: true },
        { text: `${(j.realizationBps / 100).toFixed(1)}%`, numeric: true },
      ]),
      emptyMessage: 'No jobs tracked yet. Add a job below or import a sealed sovereign.time-billing.v1 handoff.',
    });
    const controls = [
      `<p class="sov-metric-sub">Jobs: <strong>${summary.jobCount}</strong> | WIP: <strong>${escapeHtml(formatMoney(summary.totalWipBalanceCents, { grouping: true }))}</strong> | Billed: <strong>${escapeHtml(formatMoney(summary.totalBilledRevenueCents, { grouping: true }))}</strong> | Realization: <strong>${(summary.portfolioRealizationBps / 100).toFixed(1)}%</strong></p>`,
      '<div class="sov-row sov-mb-sm">',
      '<input id="sov-costing-job-id" data-testid="costing-job-id" class="sov-input" placeholder="Job ID (e.g. ENG-2026-01)" aria-label="Job ID"/>',
      '<input id="sov-costing-job-name" data-testid="costing-job-name" class="sov-input" placeholder="Job Name" aria-label="Job Name"/>',
      '<button type="button" class="sov-btn sov-btn-primary" data-testid="btn-add-job" data-action="add-costing-job">Add Job</button>',
      '</div>',
      '<div id="sov-costing-status" data-testid="costing-status" class="sov-metric-sub sov-mb-sm" role="status"></div>',
      table,
    ].join('');
    return `<div data-testid="job-costing-card">${renderCard({ title: 'Job & Cost Accounting (sovereign.time-billing.v1)', bodyHtml: controls })}</div>`;
  } finally {
    store.close();
  }
}
