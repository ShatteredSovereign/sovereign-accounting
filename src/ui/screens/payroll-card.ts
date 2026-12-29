/**
 * Plain-language Team & Payroll card for `sa ui`.
 * Strictly CSP-safe (zero inline style= or onclick=); exposes clear data-testid hooks.
 */
import { formatMoney } from '../../core/money.ts';
import { PayrollStore, type PayRunRecord, type WorkerRecord } from '../../payroll/index.ts';
import { escapeHtml, renderCard, renderDataTable } from '../design-system/index.ts';

function renderWorkersTable(workers: readonly WorkerRecord[]): string {
  return renderDataTable({
    columns: [
      { label: 'ID' },
      { label: 'Name' },
      { label: 'Type' },
      { label: 'Pay Rate', numeric: true },
      { label: 'Schedule' },
    ],
    rows: workers.map((w) => [
      { text: w.workerId },
      { text: w.name },
      { text: w.kind === 'w2' ? 'W-2 Employee' : '1099 Contractor' },
      { text: formatMoney(w.payRateCents, { grouping: true }), numeric: true },
      { text: w.payFrequency },
    ]),
    emptyMessage: 'No team members added yet. Add a W-2 employee or 1099 contractor below.',
  });
}

function renderRunSummary(lastRun: PayRunRecord | undefined): string {
  if (lastRun === undefined) return '<p class="sov-metric-sub">No pay runs calculated yet.</p>';
  const postLabel = lastRun.ledgerEntryNumber !== null
    ? `Posted as Entry #${String(lastRun.ledgerEntryNumber)}`
    : 'Not posted yet';
  return `<p class="sov-metric-sub">Latest pay run: <strong>${escapeHtml(lastRun.runId)}</strong> (${escapeHtml(lastRun.payDate)}) &middot; Gross ${escapeHtml(formatMoney(lastRun.totalGrossCents, { grouping: true }))} &middot; Net ${escapeHtml(formatMoney(lastRun.totalNetCents, { grouping: true }))} &middot; ${postLabel}</p>`;
}

/** Renders the local W-2/1099 Team & Payroll card. */
export function renderPayrollCard(booksPath: string | null): string {
  if (booksPath === null) {
    return `<div data-testid="payroll-card">${renderCard({
      title: 'Team & Payroll (W-2 & 1099)',
      bodyHtml: '<p class="sov-metric-sub">Open or create your books first to pay employees and contractors.</p>',
    })}</div>`;
  }
  const store = PayrollStore.open(booksPath);
  try {
    const workers = store.listWorkers();
    const runs = store.listPayRuns();
    const bodyHtml = [
      '<p class="sov-metric-sub">Pay W-2 employees and 1099 contractors right on your computer, calculate taxes offline, print pay stubs, and prepare CPA tax worksheets (941, 940, W-2, 1099-NEC).</p>',
      renderWorkersTable(workers),
      renderRunSummary(runs[runs.length - 1]),
      '<div class="sov-row sov-mt-sm">',
      '<input id="sov-pr-worker-id" data-testid="payroll-worker-id" class="sov-input" placeholder="ID (e.g. EMP-1)" aria-label="Worker ID"/>',
      '<input id="sov-pr-worker-name" data-testid="payroll-worker-name" class="sov-input" placeholder="Full name" aria-label="Full name"/>',
      '<select id="sov-pr-worker-kind" data-testid="payroll-worker-kind" class="sov-select" aria-label="Worker type"><option value="w2">W-2 Employee</option><option value="1099">1099 Contractor</option></select>',
      '<input id="sov-pr-worker-rate" data-testid="payroll-worker-rate" class="sov-input" placeholder="Rate in cents (e.g. 7800000)" aria-label="Pay rate in cents"/>',
      '<button type="button" class="sov-btn" data-action="payroll-add-worker" data-testid="payroll-add-worker-btn">Add Team Member</button>',
      '<button type="button" class="sov-btn sov-btn-primary" data-action="payroll-run" data-testid="payroll-run-btn">Run Payroll</button>',
      '<button type="button" class="sov-btn" data-action="payroll-worksheet" data-testid="payroll-worksheet-btn">941 Worksheet</button>',
      '</div>',
      '<div id="sov-payroll-result" data-testid="payroll-result" class="sov-metric-sub sov-mt-sm" role="status"></div>',
    ].join('');
    return `<div data-testid="payroll-card">${renderCard({ title: 'Team & Payroll (W-2 & 1099)', bodyHtml })}</div>`;
  } finally {
    store.close();
  }
}
