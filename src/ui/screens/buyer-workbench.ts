/**
 * Fresh-buyer workbench panels: journal entry form, drag-and-drop import, suspense recode queue.
 */
import type { Books } from '../../core/books.ts';
import { listSuspenseItems } from '../../recode/index.ts';
import { escapeHtml, renderCard } from '../design-system/index.ts';

function accountOptions(books: Books): string {
  return books.accounts().map((a) => `<option value="${escapeHtml(a.number)}">${escapeHtml(a.number)} ${escapeHtml(a.name)}</option>`).join('');
}

function journalLine(n: number, options: string): string {
  return [
    `<div class="sov-row" data-testid="je-line-${String(n)}">`,
    `<select name="account${String(n)}" class="sov-select" data-testid="je-account-${String(n)}">${options}</select>`,
    `<input name="debit${String(n)}" class="sov-input" data-testid="je-debit-${String(n)}" placeholder="Debit" inputmode="decimal"/>`,
    `<input name="credit${String(n)}" class="sov-input" data-testid="je-credit-${String(n)}" placeholder="Credit" inputmode="decimal"/>`,
    '</div>',
  ].join('');
}

/** Journal entry form with live balance check. */
export function renderJournalEntryCard(books: Books): string {
  const options = accountOptions(books);
  const body = [
    '<form id="sov-je-form" data-testid="journal-entry-form" class="sov-stack">',
    '<label>Date <input type="date" name="date" data-testid="je-date" class="sov-input" required/></label>',
    '<label>Memo <input name="memo" data-testid="je-memo" class="sov-input" required/></label>',
    '<label>Source citation / note <input name="citation" data-testid="je-citation" class="sov-input" placeholder="Invoice, statement line, or workpaper note"/></label>',
    journalLine(1, options),
    journalLine(2, options),
    journalLine(3, options),
    '<p id="sov-je-balance" data-testid="je-balance" class="sov-metric-sub">Balance: enter debit and credit amounts.</p>',
    '<button type="submit" class="sov-btn sov-btn-primary" data-testid="btn-submit-je">Post Journal Entry</button>',
    '<span id="sov-je-status" data-testid="je-status" class="sov-metric-sub" role="status"></span>',
    '</form>',
  ].join('');
  return renderCard({ title: 'Journal Entry', bodyHtml: body });
}

/** Drag-and-drop plus file picker for bank CSV or prior-year trial balance CSV. */
export function renderDropImportCard(): string {
  const body = [
    '<div id="sov-dropzone" data-testid="import-dropzone" class="sov-card">Drop a bank CSV or prior-year trial balance CSV here, or choose a file.</div>',
    '<form id="sov-buyer-import-form" data-testid="buyer-import-form" class="sov-row">',
    '<input type="file" id="sov-buyer-import-file" data-testid="buyer-file-import" accept=".csv,text/csv" class="sov-input"/>',
    '<select id="sov-buyer-import-kind" data-testid="buyer-import-kind" class="sov-select"><option value="auto">Auto-detect</option><option value="bank">Bank CSV</option><option value="trial-balance">Prior-year trial balance</option></select>',
    '<button type="submit" class="sov-btn sov-btn-primary" data-testid="btn-buyer-import">Preview &amp; Import</button>',
    '</form>',
    '<pre id="sov-import-preview" data-testid="import-preview" class="sov-metric-sub"></pre>',
  ].join('');
  return renderCard({ title: 'Import Bank or Trial Balance CSV', bodyHtml: body });
}

function recodeRow(item: { kind: string; id: number; memo: string }, options: string): string {
  const id = String(item.id);
  return [
    `<tr data-testid="recode-row-${escapeHtml(item.kind)}-${id}">`,
    `<td>${escapeHtml(item.kind)}</td><td>${id}</td><td>${escapeHtml(item.memo)}</td>`,
    `<td><select class="sov-select" data-testid="recode-account-${id}">${options}</select></td>`,
    `<td><button type="button" class="sov-btn sov-btn-primary" data-action="recode-item" data-kind="${escapeHtml(item.kind)}" data-id="${id}" data-testid="btn-recode-${id}">Recode</button></td>`,
    '</tr>',
  ].join('');
}

/** Queue of 6900/suspense items that can be recoded in the browser. */
export function renderRecodeQueueCard(books: Books): string {
  const items = listSuspenseItems(books);
  const options = accountOptions(books);
  const table = items.length === 0
    ? '<p class="sov-metric-sub" data-testid="recode-empty">No suspense items waiting to be recoded.</p>'
    : `<table class="sov-table" data-testid="recode-queue"><thead><tr><th>Kind</th><th>ID</th><th>Memo</th><th>Account</th><th></th></tr></thead><tbody>${items.map((i) => recodeRow(i, options)).join('')}</tbody></table>`;
  return renderCard({ title: 'Suspense / Proposal Recode Queue', bodyHtml: table });
}

/** Combined buyer workbench used on Home and Transactions. */
export function renderBuyerWorkbench(books: Books): string {
  return [renderJournalEntryCard(books), renderDropImportCard(), renderRecodeQueueCard(books)].join('\n');
}
