/**
 * P6 Invoices, Bills & 1099 Center wired to real `computeSubledgerAging` and `evaluate1099Compliance`.
 */
import { computeSubledgerAging, evaluate1099Compliance, form1099NecThresholdCents, formatMoney, type AgingReport } from '../../core/index.ts';
import { escapeHtml, renderCard, renderDataTable, renderSplitPane } from '../design-system/index.ts';
import type { UiWorkspaceSession } from '../workspace-state.ts';

function renderAgingCard(title: string, report: AgingReport): string {
  const b = report.totals;
  const table = renderDataTable({
    columns: [{ label: 'Bucket' }, { label: 'Open Amount', numeric: true }],
    rows: [
      [{ text: 'Current' }, { text: formatMoney(b.currentCents, { grouping: true }), numeric: true }],
      [{ text: '1–30 Days' }, { text: formatMoney(b.days1to30Cents, { grouping: true }), numeric: true }],
      [{ text: '31–60 Days' }, { text: formatMoney(b.days31to60Cents, { grouping: true }), numeric: true }],
      [{ text: '61–90 Days' }, { text: formatMoney(b.days61to90Cents, { grouping: true }), numeric: true }],
      [{ text: '90+ Days' }, { text: formatMoney(b.over90Cents, { grouping: true }), numeric: true }],
      [{ text: 'Total Open' }, { text: formatMoney(b.totalOpenCents, { grouping: true }), numeric: true }],
    ],
  });
  return renderCard({ title, bodyHtml: table });
}

function collectVendorProfiles(session: UiWorkspaceSession): readonly (typeof session.vendors)[number][] {
  const vendorMap = new Map(session.vendors.map((v) => [v.vendorId, v]));
  for (const d of session.apDocs) {
    if (!vendorMap.has(d.partyId)) {
      vendorMap.set(d.partyId, { vendorId: d.partyId, name: d.partyName, w9OnFile: false, entityType: 'individual', exclude1099: false });
    }
  }
  return [...vendorMap.values()];
}

function render1099Card(session: UiWorkspaceSession): string {
  const payments = session.apDocs.map((d) => ({
    vendorId: d.partyId,
    vendorName: d.partyName,
    amountCents: d.paidCents > 0n ? d.paidCents : d.totalCents,
    reportableCategory: true,
  }));
  const taxYear = session.contextBus.getState().taxYear;
  const compliance = evaluate1099Compliance(collectVendorProfiles(session), payments, form1099NecThresholdCents(taxYear), taxYear);
  const rows = compliance.map((row) => [
    { text: row.name },
    { text: formatMoney(row.totalPaidCents, { grouping: true }), numeric: true },
    { text: row.reportable1099 ? '1099 Required' : 'Below Threshold', tone: row.reportable1099 ? ('warn' as const) : ('neutral' as const) },
    { text: row.missingW9 ? 'Missing W-9' : 'W-9 Ready', tone: row.missingW9 ? ('danger' as const) : ('ok' as const) },
  ]);
  const table = renderDataTable({
    columns: [
      { label: 'Vendor' },
      { label: 'YTD Payments', numeric: true },
      { label: '1099 Status' },
      { label: 'W-9 Status' },
    ],
    rows,
    emptyMessage: 'No vendor bills recorded yet. Record a vendor bill above to track 1099-NEC thresholds.',
  });
  return renderCard({ title: '1099-NEC / MISC Vendor Threshold Tracker', bodyHtml: table });
}

/** Renders the live Invoices, Bills & 1099 Center screen. */
export function renderArapScreen(session: UiWorkspaceSession): string {
  const today = new Date().toISOString().slice(0, 10);
  const arReport = computeSubledgerAging('ar', session.arDocs, today);
  const apReport = computeSubledgerAging('ap', session.apDocs, today);
  const subtitle = session.viewDensity === 'guided'
    ? '<p class="sov-metric-sub">Track money customers owe you (Invoices) and bills you owe vendors, plus automatic 1099 alerts.</p>'
    : '';

  const formCard = renderCard({
    title: 'Record Customer Invoice or Vendor Bill',
    bodyHtml: [
      '<form id="sov-arap-form" data-testid="arap-create-form" class="sov-row">',
      '<select name="kind" data-testid="arap-kind" class="sov-select"><option value="ar">Customer Invoice (AR)</option><option value="ap">Vendor Bill (AP)</option></select>',
      '<input name="counterparty" data-testid="arap-counterparty" class="sov-input" placeholder="Customer or vendor name" required/>',
      `<input name="dueDate" data-testid="arap-due-date" type="date" class="sov-input" value="${escapeHtml(today)}" required/>`,
      '<input name="amount" data-testid="arap-amount" class="sov-input" placeholder="Amount (e.g. 750.00)" required/>',
      '<button type="submit" data-testid="btn-arap-submit" class="sov-btn sov-btn-primary">Save Document</button>',
      '<span id="sov-arap-status" class="sov-metric-sub" role="status"></span>',
      '</form>',
    ].join(''),
  });

  const agingSplit = renderSplitPane(
    renderAgingCard('Accounts Receivable Aging (Invoices)', arReport),
    renderAgingCard('Accounts Payable Aging (Bills)', apReport),
  );

  return [`<div><h1 class="sov-h1">Invoices &amp; Bills</h1>${subtitle}</div>`, formCard, agingSplit, render1099Card(session)].join('\n');
}
