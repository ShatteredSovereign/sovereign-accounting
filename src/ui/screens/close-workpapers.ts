/**
 * Close Workpapers screen: opening balances, prior-year takeover, cutoff,
 * fixed assets, loans, 1099 vendors, and property classes. Dollar inputs only.
 */
import { Books, formatMoney } from '../../core/index.ts';
import { loadCloseRegister, type CloseRegister } from '../../close/register.ts';
import { vendor1099Summary } from '../../close/workpapers.ts';
import { escapeHtml, renderCard, renderDataTable } from '../design-system/index.ts';
import type { UiWorkspaceSession } from '../workspace-state.ts';

function money(cents: bigint): string {
  return formatMoney(cents, { grouping: true });
}

function accountOptions(books: Books): string {
  return books.accounts().map((a) => `<option value="${escapeHtml(a.number)}">${escapeHtml(a.number)} ${escapeHtml(a.name)}</option>`).join('');
}

function openingCard(books: Books, register: CloseRegister): string {
  const rows = books.accounts()
    .filter((a) => a.class === 'A' || a.class === 'L' || a.class === 'E')
    .map((a) => {
      const prior = register.openingLines.find((l) => l.account === a.number);
      const value = prior === undefined ? '' : formatMoney(BigInt(prior.cents), { grouping: true });
      return `<tr><td>${escapeHtml(a.number)}</td><td>${escapeHtml(a.name)}</td><td>${escapeHtml(a.class)}</td><td><input class="sov-input sov-num" name="open-${escapeHtml(a.number)}" data-account="${escapeHtml(a.number)}" data-name="${escapeHtml(a.name)}" data-class="${escapeHtml(a.class)}" value="${escapeHtml(value)}" placeholder="0.00"/></td></tr>`;
    })
    .join('');
  const body = [
    '<p class="sov-metric-sub">Enter beginning balances in dollars. Assets, liabilities, and equity must balance. Nothing posts until you approve the proposal.</p>',
    '<form id="sov-open-form" data-testid="opening-balances-form">',
    '<label>As-of date <input class="sov-input" name="asOf" data-testid="opening-asof" type="date" value="2025-01-01"/></label>',
    `<div class="sov-table-wrap"><table class="sov-table"><thead><tr><th>Account</th><th>Name</th><th>Class</th><th class="sov-num">Amount</th></tr></thead><tbody>${rows}</tbody></table></div>`,
    '<button type="submit" class="sov-btn sov-btn-primary" data-testid="btn-opening-propose">Propose Opening Balances</button>',
    '<span id="sov-open-status" class="sov-metric-sub" role="status"></span>',
    '</form>',
  ].join('');
  return renderCard({ title: 'Opening Balances and Prior-Year Takeover', bodyHtml: body });
}

function takeoverCard(register: CloseRegister): string {
  const t = register.takeover;
  const body = [
    '<p class="sov-metric-sub">Enter prior-year ending tax carryforwards from the last filed return. These amounts travel with the tax handoff; they do not rewrite the books.</p>',
    '<form id="sov-takeover-form" data-testid="takeover-form" class="sov-row">',
    `<input class="sov-input" name="asOf" data-testid="takeover-asof" type="date" value="${escapeHtml(t?.asOf ?? '2024-12-31')}"/>`,
    `<input class="sov-input sov-num" name="aaa" data-testid="takeover-aaa" placeholder="AAA 0.00" value="${escapeHtml(t === null ? '' : formatMoney(BigInt(t.aaaCents), { grouping: true }))}"/>`,
    `<input class="sov-input sov-num" name="aep" data-testid="takeover-aep" placeholder="AE&amp;P 0.00" value="${escapeHtml(t === null ? '' : formatMoney(BigInt(t.aepCents), { grouping: true }))}"/>`,
    `<input class="sov-input sov-num" name="stock" data-testid="takeover-stock" placeholder="Stock basis 0.00" value="${escapeHtml(t === null ? '' : formatMoney(BigInt(t.stockBasisCents), { grouping: true }))}"/>`,
    `<input class="sov-input sov-num" name="debt" data-testid="takeover-debt" placeholder="Debt basis 0.00" value="${escapeHtml(t === null ? '' : formatMoney(BigInt(t.debtBasisCents), { grouping: true }))}"/>`,
    `<input class="sov-input" name="notes" data-testid="takeover-notes" placeholder="Takeover notes" value="${escapeHtml(t?.notes ?? '')}"/>`,
    '<button type="submit" class="sov-btn sov-btn-primary" data-testid="btn-takeover-save">Save Takeover Facts</button>',
    '</form>',
  ].join('');
  return renderCard({ title: 'Prior-Year Return Takeover', bodyHtml: body });
}

function cutoffCard(books: Books, session: UiWorkspaceSession, register: CloseRegister): string {
  const year = session.contextBus.getState().taxYear;
  const prior = books.proposals('all').filter((p) => p.entry.date < `${String(year)}-01-01`);
  const next = books.proposals('all').filter((p) => p.entry.date >= `${String(year + 1)}-01-01`);
  const rows = [...prior, ...next].slice(0, 50).map((p) => [
    { text: String(p.id) },
    { text: p.entry.date },
    { text: p.entry.memo },
    { text: p.entry.date < `${String(year)}-01-01` ? 'Prior-year cutoff' : 'Next-year cutoff' },
  ]);
  const notes = register.cutoffNotes.map((n) => `<li>${escapeHtml(n)}</li>`).join('');
  const body = [
    `<p class="sov-metric-sub">Rows dated outside TY ${String(year)} stay on their transaction date. Review them here before you lock the year.</p>`,
    renderDataTable({
      columns: [{ label: 'Proposal' }, { label: 'Date' }, { label: 'Description' }, { label: 'Cutoff' }],
      rows,
      emptyMessage: `No cutoff proposals outside TY ${String(year)}.`,
    }),
    notes === '' ? '' : `<ul class="sov-list">${notes}</ul>`,
  ].join('');
  return renderCard({ title: 'Year-End Cutoff', bodyHtml: body });
}

function assetsCard(register: CloseRegister): string {
  const rows = register.assets.map((a) => [
    { text: a.assetId },
    { text: a.name },
    { text: money(BigInt(a.costCents)), numeric: true },
    { text: a.method },
    { text: a.placedInService },
    { text: money(BigInt(a.accumDeprCents)), numeric: true },
    { text: a.disposedOn ?? 'Held' },
  ]);
  const body = [
    renderDataTable({
      columns: [{ label: 'ID' }, { label: 'Asset' }, { label: 'Cost', numeric: true }, { label: 'Method' }, { label: 'In Service' }, { label: 'Accum. Depr.', numeric: true }, { label: 'Status' }],
      rows,
      emptyMessage: 'No fixed assets on the register yet.',
    }),
    '<form id="sov-asset-form" data-testid="asset-form" class="sov-row">',
    '<input class="sov-input" name="assetId" data-testid="asset-id" placeholder="Asset ID" required/>',
    '<input class="sov-input" name="name" data-testid="asset-name" placeholder="Description" required/>',
    '<input class="sov-input sov-num" name="cost" data-testid="asset-cost" placeholder="Cost 0.00" required/>',
    '<input class="sov-input sov-num" name="salvage" data-testid="asset-salvage" placeholder="Salvage 0.00"/>',
    '<input class="sov-input" name="placedInService" data-testid="asset-pis" type="date" required/>',
    '<select class="sov-select" name="method" data-testid="asset-method">',
    '<option value="macrs-5yr">MACRS 5-year half-year</option>',
    '<option value="macrs-7yr">MACRS 7-year half-year</option>',
    '<option value="macrs-15yr">MACRS 15-year half-year</option>',
    '<option value="macrs-5yr-mq">MACRS 5-year mid-quarter</option>',
    '<option value="macrs-7yr-mq">MACRS 7-year mid-quarter</option>',
    '<option value="macrs-15yr-mq">MACRS 15-year mid-quarter</option>',
    '<option value="macrs-27.5yr">MACRS 27.5-year residential</option>',
    '<option value="macrs-39yr">MACRS 39-year nonresidential</option>',
    '<option value="straight-line">Straight-line</option>',
    '</select>',
    '<input class="sov-input" name="usefulLifeYears" data-testid="asset-life" placeholder="Life years" value="5"/>',
    '<input class="sov-input" name="propertyClass" data-testid="asset-class" placeholder="Property or class"/>',
    '<button type="submit" class="sov-btn sov-btn-primary" data-testid="btn-asset-save">Save Asset</button>',
    '</form>',
    '<form id="sov-depr-form" data-testid="depr-form" class="sov-row">',
    '<input class="sov-input" name="assetId" data-testid="depr-asset-id" placeholder="Asset ID"/>',
    '<button type="submit" class="sov-btn" data-testid="btn-depr-propose">Propose This Year Depreciation</button>',
    '</form>',
    '<form id="sov-dispose-form" data-testid="dispose-form" class="sov-row">',
    '<input class="sov-input" name="assetId" data-testid="dispose-asset-id" placeholder="Asset ID"/>',
    '<input class="sov-input" name="date" data-testid="dispose-date" type="date"/>',
    '<input class="sov-input sov-num" name="proceeds" data-testid="dispose-proceeds" placeholder="Proceeds 0.00"/>',
    '<button type="submit" class="sov-btn" data-testid="btn-dispose-propose">Propose Disposition</button>',
    '</form>',
  ].join('');
  return renderCard({ title: 'Fixed Assets and Dispositions', bodyHtml: body });
}

function loansCard(books: Books, register: CloseRegister): string {
  const rows = register.loans.map((l) => [
    { text: l.loanId },
    { text: l.name },
    { text: money(BigInt(l.beginningPrincipalCents)), numeric: true },
    { text: money(BigInt(l.paymentCents)), numeric: true },
    { text: l.liabilityAccount },
  ]);
  const opts = accountOptions(books);
  const body = [
    renderDataTable({
      columns: [{ label: 'ID' }, { label: 'Loan' }, { label: 'Principal', numeric: true }, { label: 'Payment', numeric: true }, { label: 'Liability' }],
      rows,
      emptyMessage: 'No loans on the register yet.',
    }),
    '<form id="sov-loan-form" data-testid="loan-form" class="sov-row">',
    '<input class="sov-input" name="loanId" data-testid="loan-id" placeholder="Loan ID" required/>',
    '<input class="sov-input" name="name" data-testid="loan-name" placeholder="Lender / loan name" required/>',
    '<input class="sov-input sov-num" name="principal" data-testid="loan-principal" placeholder="Beginning principal 0.00" required/>',
    '<input class="sov-input" name="rateBps" data-testid="loan-rate" placeholder="Rate bps (e.g. 650)" value="0"/>',
    '<input class="sov-input" name="termMonths" data-testid="loan-term" placeholder="Term months" value="12"/>',
    '<input class="sov-input" name="startDate" data-testid="loan-start" type="date"/>',
    '<input class="sov-input sov-num" name="payment" data-testid="loan-payment" placeholder="Payment 0.00"/>',
    `<select class="sov-select" name="liabilityAccount" data-testid="loan-liability">${opts}</select>`,
    `<select class="sov-select" name="interestAccount" data-testid="loan-interest">${opts}</select>`,
    `<select class="sov-select" name="cashAccount" data-testid="loan-cash">${opts}</select>`,
    '<button type="submit" class="sov-btn sov-btn-primary" data-testid="btn-loan-save">Save Loan and Propose Payment Split</button>',
    '</form>',
  ].join('');
  return renderCard({ title: 'Loans and Lines of Credit', bodyHtml: body });
}

function vendorsCard(register: CloseRegister, taxYear: number): string {
  const summary = vendor1099Summary(register, taxYear);
  const rows = summary.map((v) => [
    { text: v.vendorId },
    { text: v.vendorName },
    { text: money(v.totalPaidCents), numeric: true },
    { text: v.form },
    { text: v.reportable1099 ? '1099 required' : 'Below threshold', tone: v.reportable1099 ? 'warn' as const : 'neutral' as const },
    { text: v.w9OnFile ? 'W-9 on file' : 'Missing W-9', tone: v.w9OnFile ? 'ok' as const : 'danger' as const },
  ]);
  const body = [
    '<p class="sov-metric-sub">Import a vendor roster from Transactions, then enter year-to-date payments in dollars. Thresholds follow the selected tax year.</p>',
    renderDataTable({
      columns: [{ label: 'Vendor ID' }, { label: 'Name' }, { label: 'YTD Paid', numeric: true }, { label: 'Form' }, { label: '1099' }, { label: 'W-9' }],
      rows,
      emptyMessage: 'No vendor roster imported yet.',
    }),
    '<form id="sov-vendor-pay-form" data-testid="vendor-pay-form" class="sov-row">',
    '<input class="sov-input" name="vendorId" data-testid="vendor-id" placeholder="Vendor ID"/>',
    '<input class="sov-input sov-num" name="paid" data-testid="vendor-paid" placeholder="YTD paid 0.00"/>',
    '<select class="sov-select" name="form" data-testid="vendor-form"><option value="1099-NEC">1099-NEC</option><option value="1099-MISC">1099-MISC</option><option value="none">Not reportable</option></select>',
    '<button type="submit" class="sov-btn sov-btn-primary" data-testid="btn-vendor-save">Save Vendor Payment</button>',
    '</form>',
  ].join('');
  return renderCard({ title: '1099 Vendor Summaries', bodyHtml: body });
}

function classCard(register: CloseRegister): string {
  const rows = register.classTags.map((t) => [{ text: String(t.proposalId) }, { text: t.className }]);
  const body = [
    '<p class="sov-metric-sub">Tag a review-queue proposal with a property or class. Bank files that already carry a property column are tagged on import.</p>',
    renderDataTable({
      columns: [{ label: 'Proposal' }, { label: 'Class / Property' }],
      rows,
      emptyMessage: 'No property or class tags yet.',
    }),
    '<form id="sov-class-form" data-testid="class-form" class="sov-row">',
    '<input class="sov-input" name="proposalId" data-testid="class-proposal" placeholder="Proposal ID"/>',
    '<input class="sov-input" name="className" data-testid="class-name" placeholder="Property or class"/>',
    '<button type="submit" class="sov-btn sov-btn-primary" data-testid="btn-class-save">Save Tag</button>',
    '</form>',
  ].join('');
  return renderCard({ title: 'Property and Class Tags', bodyHtml: body });
}

/** Renders the Close Workpapers screen. */
export function renderCloseWorkpapersScreen(session: UiWorkspaceSession, books: Books): string {
  if (session.activeBooksPath === null) return '<p>Open a set of books first.</p>';
  const register = loadCloseRegister(session.activeBooksPath);
  const year = session.contextBus.getState().taxYear;
  return [
    '<div><h1 class="sov-h1">Close Workpapers</h1><p class="sov-metric-sub">Dollar-input worksheets for opening balances, cutoff, assets, loans, 1099s, and property classes. Proposals still need your approval.</p></div>',
    openingCard(books, register),
    takeoverCard(register),
    cutoffCard(books, session, register),
    assetsCard(register),
    loansCard(books, register),
    vendorsCard(register, year),
    classCard(register),
  ].join('\n');
}
