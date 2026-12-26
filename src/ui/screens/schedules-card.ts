/**
 * CPA Schedules interactive card tucked into /reports when in CPA view density.
 * Strictly CSP-safe (zero inline style= or onclick=).
 */
import { renderCard } from '../design-system/index.ts';

/** Renders the CPA Schedules panel on the Reports screen (CPA density). */
export function renderSchedulesCard(): string {
  const body = [
    '<p class="sov-metric-sub">Deterministic integer-cent CPA workpapers: RE prior-return tie-out, merchant payout gross-up, S-Corp §1367 basis, loan amortization, fixed-asset disposal, ASC 842 leases, COGS, sales-tax nexus, and Form 8275 triggers.</p>',
    '<div class="sov-row sov-mb-sm">',
    '<select id="sov-schedule-kind" data-testid="schedule-kind-select" class="sov-select" aria-label="CPA Schedule">',
    '<option value="re-tieout">Retained Earnings Prior-Return Tie-Out</option>',
    '<option value="loan-amort">Loan Amortization &amp; P/I Split</option>',
    '<option value="scorp-basis">S-Corp §1367 Shareholder Basis</option>',
    '<option value="cogs">Inventory COGS Tie-Out</option>',
    '</select>',
    '<button type="button" class="sov-btn sov-btn-primary" data-testid="btn-run-schedule" data-action="run-schedule">Run Sample Schedule</button>',
    '</div>',
    '<pre id="sov-schedule-output" data-testid="schedule-output" class="sov-metric-sub">Select a schedule and click Run Sample Schedule to inspect balanced JE proposals and workpapers.</pre>',
  ].join('');
  return `<div data-testid="cpa-schedules-card">${renderCard({ title: 'CPA Schedules &amp; Workpapers', bodyHtml: body })}</div>`;
}
