/**
 * P6 Reports, 3-Hop Drill-Down & Exports screen wired to real financial statements and exporters.
 */
import {
  Books,
  buildBalanceSheet,
  buildIncomeStatement,
  buildSixColumnTrialBalance,
  buildStatementOfCashFlows,
  formatMoney,
  type StatementLine,
} from '../../core/index.ts';
import { escapeHtml, renderCard, renderDataTable } from '../design-system/index.ts';
import type { UiWorkspaceSession } from '../workspace-state.ts';
import { renderMultiBookCard } from './multibook-card.ts';
import { loadModuleRegistryState } from '../../modules/index.ts';
import { renderRound6ReportsCards } from './round6-drawers.ts';
import { renderSchedulesCard } from './schedules-card.ts';
import { renderForensicCard } from './forensic-card.ts';
import { noteFeatureGuideVisit } from '../feature-guide.ts';

function renderDrillTable(lines: readonly StatementLine[], emptyMsg: string): string {
  if (lines.length === 0) return `<div class="sov-empty">${escapeHtml(emptyMsg)}</div>`;
  const rows = lines
    .map(
      (line) =>
        `<tr><td><button type="button" class="sov-btn sov-drill-btn" data-testid="drill-account-${escapeHtml(line.account)}" data-action="drill-account" data-account="${escapeHtml(line.account)}">${escapeHtml(line.account)} — ${escapeHtml(line.name)}</button></td><td class="sov-num">${escapeHtml(formatMoney(line.amountCents, { grouping: true }))}</td></tr>`,
    )
    .join('');
  return `<div class="sov-table-wrap"><table class="sov-table sov-reports-table"><thead><tr><th>Account (Click to Drill Down)</th><th class="sov-num">Amount</th></tr></thead><tbody>${rows}</tbody></table></div>`;
}

function renderExportBar(isCpa: boolean): string {
  const buttons = [
    '<a class="sov-btn sov-btn-primary" data-testid="export-xlsx" href="/api/export?format=xlsx">Download Excel (.xlsx)</a>',
    '<a class="sov-btn" data-testid="export-tax-handoff" href="/api/export?format=tax-handoff">Tax Packet (.json)</a>',
    '<a class="sov-btn" data-testid="export-qbo" href="/api/export?format=qbo">QuickBooks Online CSV</a>',
    '<a class="sov-btn" data-testid="export-xero" href="/api/export?format=xero">Xero CSV</a>',
  ];
  if (isCpa) {
    buttons.push(
      '<a class="sov-btn" data-testid="export-wave" href="/api/export?format=wave">Wave CSV</a>',
      '<a class="sov-btn" data-testid="export-freshbooks" href="/api/export?format=freshbooks">FreshBooks CSV</a>',
      '<a class="sov-btn" data-testid="export-iif" href="/api/export?format=iif">QuickBooks Desktop (.iif)</a>',
    );
  }
  const attestHtml = '<div class="sov-mt-sm"><label class="sov-row"><input type="checkbox" id="sov-export-attest" data-testid="export-attest-checkbox"/> <span>I have verified every line and figure in this export before filing or delivery (stamps SHA-256 attestation).</span></label><div id="sov-attest-status" data-testid="attest-status" class="sov-metric-sub" role="status"></div></div>';
  return renderCard({
    title: 'One-Click Exports & Tax Packet',
    bodyHtml: `<div class="sov-row">${buttons.join('')}</div>${attestHtml}`,
  });
}

function renderLiveTrialBalanceCard(books: Books): string {
  const tb = books.trialBalance();
  const rows = tb.rows
    .map((r) => `<tr><td>${escapeHtml(r.account)} ${escapeHtml(r.name)}</td><td class="sov-num">${escapeHtml(formatMoney(r.debitCents, { grouping: true }))}</td><td class="sov-num">${escapeHtml(formatMoney(r.creditCents, { grouping: true }))}</td></tr>`)
    .join('');
  const body = tb.rows.length === 0
    ? '<div class="sov-empty">Post at least one transaction to populate the Trial Balance.</div>'
    : `<div class="sov-table-wrap"><table class="sov-table sov-reports-table" data-testid="reports-trial-balance"><thead><tr><th>Account</th><th class="sov-num">Debit</th><th class="sov-num">Credit</th></tr></thead><tbody>${rows}</tbody><tfoot><tr><td>Totals</td><td class="sov-num">${escapeHtml(formatMoney(tb.totalDebitCents, { grouping: true }))}</td><td class="sov-num">${escapeHtml(formatMoney(tb.totalCreditCents, { grouping: true }))}</td></tr></tfoot></table></div>`;
  const badge = tb.balanced ? renderBadgeSafe('Balanced $0.00') : renderBadgeSafe('Out of balance');
  return renderCard({ title: 'Trial Balance', actionsHtml: badge, bodyHtml: body });
}

function renderBadgeSafe(label: string): string {
  return `<span class="sov-badge sov-badge-ok" data-testid="tb-balanced-badge">${escapeHtml(label)}</span>`;
}

function statementRow(label: string, amount: string, testid: string): string {
  return `<tr data-testid="${escapeHtml(testid)}"><td>${escapeHtml(label)}</td><td class="sov-num">${escapeHtml(amount)}</td></tr>`;
}

function renderBalanceSheetTable(bs: ReturnType<typeof buildBalanceSheet>): string {
  const lines = [...bs.assets, ...bs.liabilities, ...bs.equity];
  if (lines.length === 0 && bs.currentNetIncomeCents === 0n) {
    return '<div class="sov-empty">No posted asset, liability, or equity balances yet.</div>';
  }
  const drill = lines.length === 0 ? '' : renderDrillTable(lines, '');
  const ni = bs.currentNetIncomeCents === 0n
    ? ''
    : statementRow('Current Period Net Income', formatMoney(bs.currentNetIncomeCents, { grouping: true }), 'bs-current-net-income');
  const totalEquity = bs.totalEquityCents + bs.currentNetIncomeCents;
  const summary = [
    statementRow('Total Assets', formatMoney(bs.totalAssetsCents, { grouping: true }), 'bs-total-assets'),
    statementRow('Total Equity', formatMoney(totalEquity, { grouping: true }), 'bs-total-equity'),
    statementRow('Total Liabilities & Equity', formatMoney(bs.totalLiabilitiesAndEquityCents, { grouping: true }), 'bs-total-liabilities-equity'),
  ].join('');
  return `${drill}<div class="sov-table-wrap"><table class="sov-table sov-reports-table" data-testid="reports-balance-sheet"><tbody>${ni}${summary}</tbody></table></div>`;
}

function renderSixColTbCard(books: Books): string {
  const six = buildSixColumnTrialBalance(books.trialBalance(), []);
  const table = renderDataTable({
    columns: [
      { label: 'Account' },
      { label: 'Unadjusted', numeric: true },
      { label: 'AJE', numeric: true },
      { label: 'Adjusted', numeric: true },
      { label: 'Tax', numeric: true },
    ],
    rows: six.rows.map((r) => [
      { text: `${r.account} ${r.name}` },
      { text: formatMoney(r.unadjustedCents, { grouping: true }), numeric: true },
      { text: formatMoney(r.ajeCents, { grouping: true }), numeric: true },
      { text: formatMoney(r.adjustedCents, { grouping: true }), numeric: true },
      { text: formatMoney(r.taxCents, { grouping: true }), numeric: true },
    ]),
    emptyMessage: 'Post at least one transaction to populate the 6-Column Trial Balance.',
  });
  return renderCard({ title: '6-Column CPA Trial Balance', bodyHtml: table });
}

/** Renders the live Reports, 3-Hop Drill-Down, and Exports screen. */
export function renderReportsScreen(session: UiWorkspaceSession, books: Books): string {
  noteFeatureGuideVisit(session.dataDir, 'reports');
  const tb = books.trialBalance();
  const pnl = buildIncomeStatement(tb);
  const bs = buildBalanceSheet(tb);
  const cashFlow = buildStatementOfCashFlows('Current Period', 0n, [
    { description: 'Operating Net Income', section: 'operating', amountCents: pnl.netIncomeCents },
  ]);
  const subtitle = session.viewDensity === 'guided'
    ? '<p class="sov-metric-sub">Click any account line to drill straight down to the underlying ledger entries and source file.</p>'
    : '';

  const pnlCard = renderCard({
    title: `Profit & Loss (Net: ${formatMoney(pnl.netIncomeCents, { grouping: true })})`,
    bodyHtml: renderDrillTable([...pnl.revenue, ...pnl.expenses], 'No posted revenue or expense entries yet.'),
  });
  const bsCard = renderCard({
    title: `Balance Sheet (Assets: ${formatMoney(bs.totalAssetsCents, { grouping: true })})`,
    bodyHtml: renderBalanceSheetTable(bs),
  });
  const drillPanel = renderCard({
    title: '3-Hop Drill-Down Inspector (Report Line -> Ledger -> Source)',
    bodyHtml: `<div class="sov-row sov-mb-sm"><label><input type="checkbox" id="sov-basis-toggle" data-testid="report-basis-toggle"/> Show Cash-Basis Summary</label><span class="sov-metric-sub">Direct Cash Flow Ending: ${formatMoney(cashFlow.endingCashCents, { grouping: true })}</span></div><div id="sov-drill-output" data-testid="drill-output" class="sov-metric-sub">Click any account button above to inspect its posted ledger lines and source provenance.</div>`,
  });

  const sections = [
    `<div><h1 class="sov-h1">Reports &amp; Tax Packet</h1>${subtitle}</div>`,
    renderExportBar(session.viewDensity === 'cpa'),
    renderRound6ReportsCards(session),
    pnlCard,
    bsCard,
    renderLiveTrialBalanceCard(books),
    drillPanel,
    renderForensicCard(session.contextBus.getState().taxYear),
  ];
  if (session.viewDensity === 'cpa') {
    sections.push(renderSixColTbCard(books));
    sections.push(renderMultiBookCard(session, books));
    if (loadModuleRegistryState(session.dataDir).enabled['fixed-assets']) sections.push(renderSchedulesCard());
  }
  return sections.join('\n');
}
