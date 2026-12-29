/**
 * P6 Home Dashboard screen renderer wired directly to real Books financials.
 * Adapts smoothly across Guided, Standard, and CPA view densities.
 */
import { Books, buildBalanceSheet, buildIncomeStatement, formatMoney } from '../../core/index.ts';
import { escapeHtml, renderBadge, renderBanner, renderCard, renderMetricTile } from '../design-system/index.ts';
import type { UiWorkspaceSession } from '../workspace-state.ts';
import { renderBuyerWorkbench } from './buyer-workbench.ts';
import { renderFeatureGuideCard } from '../feature-guide.ts';

function sumCashAssetsCents(books: Books): bigint {
  const bs = buildBalanceSheet(books.trialBalance());
  let total = 0n;
  for (const row of bs.assets) {
    if (row.account.startsWith('10') || row.name.toLowerCase().includes('cash') || row.name.toLowerCase().includes('bank')) {
      total += row.amountCents;
    }
  }
  return total;
}

function renderGuidedSteps(openProposals: number, hasUndoBatch: boolean): string {
  const undoBtn = hasUndoBatch
    ? '<button type="button" class="sov-btn sov-btn-danger" data-testid="btn-undo-last-import" data-action="rollback-batch">Undo Last Import</button>'
    : '<span class="sov-metric-sub">No recent import to undo.</span>';
  return [
    '<div class="sov-grid">',
    renderCard({
      title: '1. Import a Bank Statement',
      bodyHtml: '<p class="sov-metric-sub">Upload a CSV, OFX, Excel, or PDF bank file in one click.</p><a class="sov-btn sov-btn-primary" data-testid="home-step-import" href="/transactions">Open Transactions</a>',
    }),
    renderCard({
      title: '2. Review & Approve Items',
      bodyHtml: `<p class="sov-metric-sub">${String(openProposals)} item(s) waiting for your approval.</p><a class="sov-btn" data-testid="home-step-review" href="/transactions">Review Queue</a>`,
    }),
    renderCard({
      title: '3. Reconcile Bank Balance',
      bodyHtml: '<p class="sov-metric-sub">Match your books to your bank statement ending balance.</p><a class="sov-btn" data-testid="home-step-reconcile" href="/reconcile">Open Reconcile</a>',
    }),
    renderCard({
      title: '4. Reports & Tax Packet',
      bodyHtml: `<p class="sov-metric-sub">View Profit &amp; Loss, Balance Sheet, and download exports.</p><div class="sov-row"><a class="sov-btn" data-testid="home-step-reports" href="/reports">Open Reports</a>${undoBtn}</div>`,
    }),
    '</div>',
  ].join('');
}

/** Renders the live Home Dashboard screen from the active Books SQLite database. */
export function renderHomeScreen(session: UiWorkspaceSession, books: Books): string {
  const status = books.status();
  const verify = books.verify();
  const tb = books.trialBalance();
  const pnl = buildIncomeStatement(tb);
  const cashCents = sumCashAssetsCents(books);
  const subtitle = session.viewDensity === 'guided'
    ? '<p class="sov-metric-sub">Your live financial snapshot. Everything stays private on your computer.</p>'
    : '';

  const integrityBanner = verify.ok
    ? renderBanner({
        tone: 'ok',
        message: `Ledger hash chain verified (${String(status.entries)} posted entries, ${String(status.openProposals)} awaiting approval).`,
      })
    : renderBanner({ tone: 'danger', message: 'Ledger integrity verification reported issues.' });

  const kpis = [
    '<div class="sov-grid" data-testid="home-kpi-grid">',
    renderMetricTile({ label: 'Cash & Bank', value: formatMoney(cashCents, { grouping: true }), subtitle: 'Verified ledger balance', tone: cashCents >= 0n ? 'ok' : 'warn' }),
    renderMetricTile({ label: 'Total Income', value: formatMoney(pnl.totalRevenueCents, { grouping: true }), subtitle: 'Posted revenue', tone: 'ok' }),
    renderMetricTile({ label: 'Total Expenses', value: formatMoney(pnl.totalExpenseCents, { grouping: true }), subtitle: 'Posted expenses' }),
    renderMetricTile({ label: 'Net Income', value: formatMoney(pnl.netIncomeCents, { grouping: true }), subtitle: `Tier: ${escapeHtml(session.activeTier)}`, tone: pnl.netIncomeCents >= 0n ? 'ok' : 'danger' }),
    '</div>',
  ].join('');

  const attnLine = status.openProposals > 0
    ? `<li>${renderBadge(`${String(status.openProposals)} open`, 'warn')} Proposals waiting for human sign-off — <a href="/transactions" data-testid="attention-review-link">Review now</a></li>`
    : `<li>${renderBadge('All clear', 'ok')} No unapproved proposals in the queue.</li>`;
  const attentionCard = renderCard({
    title: 'Needs Your Attention',
    bodyHtml: `<ul class="sov-list">${attnLine}</ul>`,
  });

  const stepsHtml = renderGuidedSteps(status.openProposals, session.lastImportProposalIds.length > 0);
  return [
    `<div><h1 class="sov-h1">Home — ${escapeHtml(status.name)}</h1>${subtitle}</div>`,
    renderFeatureGuideCard(session.dataDir, session.activeBooksPath),
    integrityBanner,
    kpis,
    attentionCard,
    stepsHtml,
    renderBuyerWorkbench(books),
  ].join('\n');
}
