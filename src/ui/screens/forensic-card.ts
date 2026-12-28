/**
 * Forensic GL Cleanup & PBC card rendered on /reports.
 * Strictly CSP-safe (zero inline style= or onclick=).
 */
import { renderCard } from '../design-system/index.ts';

/** Renders the 1-click Forensic GL Cleanup & PBC panel for the active tax year. */
export function renderForensicCard(taxYear: number): string {
  const year = String(taxYear);
  const body = [
    '<p class="sov-metric-sub">Deterministic scan of messy imported books: retained-earnings rollforward, abnormal signs, expensed capex, loan and disposal misposts, suspense, YoY spikes, and client PBC questions. Correcting AJEs stay PROPOSED until a person signs.</p>',
    '<div class="sov-row">',
    '<button type="button" class="sov-btn sov-btn-primary" data-testid="btn-forensic-scan" data-action="forensic-scan">Run Forensic Cleanup</button>',
    '<button type="button" class="sov-btn" data-testid="btn-forensic-draft-ajes" data-action="forensic-draft-ajes">Draft correcting AJEs to Review Queue</button>',
    '</div>',
    '<div id="sov-forensic-status" data-testid="forensic-status" class="sov-metric-sub sov-mt-sm" role="status">Click Run Forensic Cleanup to inspect findings.</div>',
    '<p class="sov-metric-sub"><strong>Findings</strong></p>',
    '<pre id="sov-forensic-findings" data-testid="forensic-findings" class="sov-metric-sub sov-forensic-pre"></pre>',
    '<p class="sov-metric-sub"><strong>YoY variances and outliers</strong></p>',
    '<pre id="sov-forensic-yoy" data-testid="forensic-yoy" class="sov-metric-sub sov-forensic-pre"></pre>',
    '<p class="sov-metric-sub"><strong>PBC client questions</strong></p>',
    '<pre id="sov-forensic-pbc" data-testid="forensic-pbc" class="sov-metric-sub sov-forensic-pre"></pre>',
    '<p class="sov-metric-sub"><strong>Rounding variance</strong></p>',
    '<pre id="sov-forensic-rounding" data-testid="forensic-rounding" class="sov-metric-sub sov-forensic-pre"></pre>',
  ].join('');
  return `<div data-testid="forensic-cleanup-card" data-year="${year}">${renderCard({ title: 'Forensic GL Cleanup & PBC', bodyHtml: body })}</div>`;
}
