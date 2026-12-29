/**
 * P6 Classic 2-Pane Bank Reconciliation screen wired to real `reconcileStatement`.
 */
import { Books, formatMoney, reconcileStatement, type LedgerItem } from '../../core/index.ts';
import { escapeHtml, renderBanner, renderCard, renderSplitPane } from '../design-system/index.ts';
import type { UiWorkspaceSession } from '../workspace-state.ts';
import { noteFeatureGuideVisit } from '../feature-guide.ts';

function collectCashLedgerItems(books: Books): readonly LedgerItem[] {
  const gl = books.generalLedger();
  const cashAccount =
    gl.find((a) => a.account.startsWith('10') || a.name.toLowerCase().includes('cash') || a.name.toLowerCase().includes('bank')) ?? gl[0];
  if (cashAccount === undefined) return [];
  return cashAccount.lines.map((line) => ({
    entryRef: `E${String(line.entry)}`,
    date: line.date,
    amountCents: line.amountCents,
    memo: line.memo,
  }));
}

function renderCheckList(items: readonly LedgerItem[], clearedIds: ReadonlySet<string>, label: string): string {
  if (items.length === 0) return `<p class="sov-metric-sub">No posted ${escapeHtml(label.toLowerCase())} yet.</p>`;
  return items
    .map((item) => {
      const checked = clearedIds.has(item.entryRef) ? ' checked' : '';
      return [
        '<label class="sov-check-row">',
        `<span><input type="checkbox" data-testid="reconcile-toggle-${escapeHtml(item.entryRef)}" data-action="reconcile-toggle" data-id="${escapeHtml(item.entryRef)}"${checked}/> ${escapeHtml(item.date)} — ${escapeHtml(item.memo)}</span>`,
        `<span class="sov-num">${formatMoney(item.amountCents, { grouping: true })}</span>`,
        '</label>',
      ].join('');
    })
    .join('');
}

/** Renders the live 2-Pane Bank Reconciliation screen. */
export function renderReconcileScreen(session: UiWorkspaceSession, books: Books): string {
  noteFeatureGuideVisit(session.dataDir, 'reconcile');
  const ledgerItems = collectCashLedgerItems(books);
  const deposits = ledgerItems.filter((i) => i.amountCents >= 0n);
  const payments = ledgerItems.filter((i) => i.amountCents < 0n);
  const statementItems = ledgerItems
    .filter((i) => session.clearedEntryIds.has(i.entryRef))
    .map((i) => ({ id: `S-${i.entryRef}`, date: i.date, amountCents: i.amountCents, description: i.memo }));

  const report = reconcileStatement({
    account: '1000',
    statementDate: new Date().toISOString().slice(0, 10),
    openingBalanceCents: 0n,
    statementEndingCents: session.statementEndingCents,
    statementItems,
    ledgerItems,
  });

  const subtitle = session.viewDensity === 'guided'
    ? '<p class="sov-metric-sub">Match your books to your bank statement. When Difference reaches $0.00, your bank is reconciled.</p>'
    : '';
  const diffTone = report.differenceCents === 0n ? 'ok' : 'warn';
  const diffBanner = renderBanner({
    tone: diffTone,
    message: `Statement Ending: ${formatMoney(session.statementEndingCents, { grouping: true })} | Cleared Balance: ${formatMoney(report.clearedLedgerEndingCents, { grouping: true })} | Difference: ${formatMoney(report.differenceCents, { grouping: true })}`,
    actionHtml: `<span data-testid="reconcile-diff-banner">${report.differenceCents === 0n ? 'Reconciled ($0.00)' : 'In Progress'}</span>`,
  });

  const controls = renderCard({
    title: 'Statement Ending Balance',
    bodyHtml: `<form id="sov-reconcile-form" data-testid="reconcile-form" class="sov-row"><input type="text" name="statementEnding" data-testid="reconcile-statement-balance" class="sov-input" value="${escapeHtml(formatMoney(session.statementEndingCents))}" placeholder="0.00"/><button type="submit" data-testid="btn-run-reconcile" class="sov-btn sov-btn-primary">Update Statement Balance</button><span id="sov-reconcile-status" class="sov-metric-sub" role="status"></span></form>`,
  });

  const split = renderSplitPane(
    renderCard({ title: `Deposits & Credits (${String(deposits.length)})`, bodyHtml: renderCheckList(deposits, session.clearedEntryIds, 'Deposits') }),
    renderCard({ title: `Checks & Payments (${String(payments.length)})`, bodyHtml: renderCheckList(payments, session.clearedEntryIds, 'Payments') }),
  );

  return [`<div><h1 class="sov-h1">Reconcile</h1>${subtitle}</div>`, diffBanner, controls, split].join('\n');
}
