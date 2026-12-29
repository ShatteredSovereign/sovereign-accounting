/**
 * Multi-Book Policy Lenses & FP&A Covenant Simulator card rendered on /reports in CPA view density.
 * Strict CSP: zero inline styles or event handlers; all interactive elements carry data-testid hooks.
 */
import type { Books } from '../../core/books.ts';
import { formatMoney } from '../../core/money.ts';
import { MultiBookStore, computeLensComparison, resolvePolicyLenses } from '../../multibook/index.ts';
import { escapeHtml, renderBadge, renderCard, renderDataTable } from '../design-system/index.ts';
import type { UiWorkspaceSession } from '../workspace-state.ts';

function renderBridgeSummary(cmp: ReturnType<typeof computeLensComparison>): string {
  if (cmp.bookToTaxBridge === null) return '';
  const b = cmp.bookToTaxBridge;
  return [
    '<div class="sov-row sov-mt-sm" data-testid="book-to-tax-bridge">',
    `<span class="sov-metric-sub">Book NI: <strong>${escapeHtml(formatMoney(b.bookNetIncomeCents, { grouping: true }))}</strong></span>`,
    `<span class="sov-metric-sub">Permanent: <strong>${escapeHtml(formatMoney(b.totalPermanentCents, { grouping: true }))}</strong></span>`,
    `<span class="sov-metric-sub">Temporary: <strong>${escapeHtml(formatMoney(b.totalTemporaryCents, { grouping: true }))}</strong></span>`,
    `<span class="sov-metric-sub">Taxable Income: <strong>${escapeHtml(formatMoney(b.taxableIncomeCents, { grouping: true }))}</strong></span>`,
    '</div>',
  ].join('');
}

function renderLensControls(): string {
  return [
    '<div class="sov-row sov-mt-sm">',
    '<select id="sov-mb-lens" data-testid="mb-lens-select" class="sov-select" aria-label="Target lens"><option value="tax">Tax Lens</option><option value="bank_covenant">Bank-Covenant Lens</option></select>',
    '<input id="sov-mb-dr" data-testid="mb-debit-account" class="sov-input" type="text" placeholder="Debit acct (e.g. 5000)" />',
    '<input id="sov-mb-cr" data-testid="mb-credit-account" class="sov-input" type="text" placeholder="Credit acct (e.g. 1500)" />',
    '<input id="sov-mb-cents" data-testid="mb-amount-cents" class="sov-input" type="text" placeholder="Amount cents (e.g. 50000)" />',
    '<input id="sov-mb-rationale" data-testid="mb-rationale" class="sov-input" type="text" placeholder="Authority & rationale" />',
    '<button type="button" class="sov-btn sov-btn-primary" data-testid="btn-mb-add-adj" data-action="mb-add-adj">Add Lens Adjustment</button>',
    '</div>',
    '<div id="sov-mb-adj-status" data-testid="mb-adj-status" class="sov-metric-sub sov-mt-sm" role="status"></div>',
    '<div class="sov-row sov-mt-sm">',
    '<input id="sov-cov-debt-svc" data-testid="cov-debt-service" class="sov-input" type="text" placeholder="Annual debt service cents" value="1000000" />',
    '<input id="sov-cov-total-debt" data-testid="cov-total-debt" class="sov-input" type="text" placeholder="Total debt cents" value="5000000" />',
    '<input id="sov-cov-min-dscr" data-testid="cov-min-dscr" class="sov-input" type="text" placeholder="Min DSCR bps (12500=1.25x)" value="12500" />',
    '<button type="button" class="sov-btn" data-testid="btn-cov-sim" data-action="cov-sim">Run Covenant Simulator</button>',
    '</div>',
    '<div id="sov-cov-result" data-testid="cov-result" class="sov-metric-sub sov-mt-sm" role="status"></div>',
  ].join('');
}

function renderComparisonTable(cmp: ReturnType<typeof computeLensComparison>): string {
  return renderDataTable({
    columns: [
      { label: 'Policy Lens' },
      { label: 'Net Income', numeric: true },
      { label: 'Assets', numeric: true },
      { label: 'Adjs', numeric: true },
      { label: 'Balanced' },
    ],
    rows: cmp.projections.map((p) => [
      { text: `${p.lens.name} (${p.lens.id})` },
      { text: formatMoney(p.incomeStatement.netIncomeCents, { grouping: true }), numeric: true },
      { text: formatMoney(p.balanceSheet.totalAssetsCents, { grouping: true }), numeric: true },
      { text: String(p.adjustmentsApplied.length), numeric: true },
      { text: p.trialBalance.balanced ? 'Balanced' : 'Unbalanced' },
    ]),
    emptyMessage: 'No policy lens projections available.',
  });
}

/** Renders the Multi-Book Policy Lenses & FP&A Covenant Simulator card for CPA mode on /reports. */
export function renderMultiBookCard(session: UiWorkspaceSession, books: Books): string {
  if (session.activeBooksPath === null) return '';
  const store = MultiBookStore.open(session.activeBooksPath);
  try {
    const lenses = resolvePolicyLenses(['book', 'tax', 'bank_covenant'], store.listCustomLenses());
    const cmp = computeLensComparison(books, lenses, null, store.listAdjustments());
    const body = [
      '<p class="sov-metric-sub">Non-destructive Book, Tax, and Bank-Covenant overlays layered over the canonical GL (ADR 0011).</p>',
      renderComparisonTable(cmp),
      renderBridgeSummary(cmp),
      renderLensControls(),
    ].join('');
    return renderCard({
      title: 'Multi-Book Policy Lenses & FP&A Covenant Simulator',
      actionsHtml: renderBadge('ADR 0011', 'neutral'),
      bodyHtml: body,
    });
  } finally {
    store.close();
  }
}
