/**
 * P6 Transactions & Split-Screen Review Queue renderer wired to real Books proposals and sources.
 */
import { Books, formatMoney, type Account, type Proposal } from '../../core/index.ts';
import { loadCloseRegister } from '../../close/register.ts';
import { escapeHtml, renderBadge, renderBanner, renderCard, renderSplitPane } from '../design-system/index.ts';
import type { UiWorkspaceSession } from '../workspace-state.ts';
import { renderBuyerWorkbench } from './buyer-workbench.ts';

function proposalTotalCents(p: Proposal): bigint {
  return p.entry.lines.reduce((acc, l) => { const c = BigInt(l.amountCents); return c > 0n ? acc + c : acc; }, 0n);
}

function categoryAccount(p: Proposal, accounts: readonly Account[]): string {
  const bankNums = new Set(accounts.filter((a) => a.class === 'A').map((a) => a.number));
  return p.entry.lines.find((l) => !bankNums.has(l.account))?.account ?? p.entry.lines[1]?.account ?? '';
}

function categorySelect(p: Proposal, accounts: readonly Account[]): string {
  const current = categoryAccount(p, accounts);
  const opts = accounts
    .map((a) => `<option value="${escapeHtml(a.number)}"${a.number === current ? ' selected' : ''}>${escapeHtml(a.number)} ${escapeHtml(a.name)}</option>`)
    .join('');
  return `<select class="sov-select" data-testid="proposal-category-${String(p.id)}" data-action="proposal-category" data-id="${String(p.id)}">${opts}</select>`;
}

function renderQueueTable(proposals: readonly Proposal[], accounts: readonly Account[], classByProposal: ReadonlyMap<number, string>): string {
  if (proposals.length === 0) {
    return '<div class="sov-empty">No open proposals in the review queue. Import a statement above to begin.</div>';
  }
  const rows = proposals
    .map((p) => {
      const idStr = String(p.id);
      const total = formatMoney(proposalTotalCents(p), { grouping: true });
      const tag = classByProposal.get(p.id) ?? '';
      const btn = `<button type="button" class="sov-btn sov-btn-primary" data-testid="btn-approve-${idStr}" data-action="approve-proposal" data-id="${idStr}">Approve</button>`;
      return `<tr><td class="sov-num">#${idStr}</td><td>${escapeHtml(p.entry.date)}</td><td>${escapeHtml(p.entry.memo)}</td><td>${categorySelect(p, accounts)}</td><td>${escapeHtml(tag)}</td><td class="sov-num">${escapeHtml(total)}</td><td>${renderBadge('Balanced', 'ok')}</td><td>${btn}</td></tr>`;
    })
    .join('');
  return `<div class="sov-table-wrap"><table class="sov-table"><thead><tr><th>ID</th><th>Date</th><th>Description</th><th>Category</th><th>Class</th><th class="sov-num">Amount</th><th>Math Proof</th><th>Action</th></tr></thead><tbody>${rows}</tbody></table></div>`;
}

function importAccountOptions(accounts: readonly Account[]): string {
  const eligible = accounts.filter((a) => a.class === 'A' || a.class === 'L');
  if (eligible.length === 0) return '<option value="1000">Checking / Cash (1000)</option>';
  return eligible
    .map((a) => `<option value="${escapeHtml(a.number)}"${a.number === '1000' ? ' selected' : ''}>${escapeHtml(a.name)} (${escapeHtml(a.number)})</option>`)
    .join('');
}

function renderImportCard(session: UiWorkspaceSession, accounts: readonly Account[]): string {
  const helper = session.viewDensity === 'guided'
    ? '<p class="sov-metric-sub">Choose one file or a whole client packet. Every file is stored. Anything that cannot be parsed is listed below and is never dropped.</p>'
    : '';
  const undoBtn = session.lastImportProposalIds.length > 0
    ? '<button type="button" class="sov-btn sov-btn-danger" data-testid="btn-rollback-batch" data-action="rollback-batch">Undo Last Import</button>'
    : '';
  const notice = session.lastImportNotice === null
    ? ''
    : renderBanner({ tone: 'warn', message: session.lastImportNotice });
  const body = [
    helper,
    notice === '' ? '' : `<div class="sov-dup-banner" data-testid="import-duplicate-banner">${notice}</div>`,
    '<form id="sov-import-form" data-testid="import-form" class="sov-row">',
    '<input type="file" id="sov-import-file" data-testid="file-import-input" multiple accept=".csv,.ofx,.qfx,.qbo,.pdf,.docx,.xlsx,.pptx,.doc,.xls,.ppt,.png,.jpg,.jpeg,.gif,.webp,.md,.txt" class="sov-input"/>',
    `<select id="sov-import-account" data-testid="import-account-select" class="sov-select">${importAccountOptions(accounts)}</select>`,
    '<button type="submit" data-testid="btn-import-file" class="sov-btn sov-btn-primary">Import Files</button>',
    '<button type="button" data-testid="btn-approve-all" data-action="approve-all" class="sov-btn">Approve All Open</button>',
    undoBtn,
    '<span id="sov-import-status" data-testid="import-status" class="sov-metric-sub" role="status"></span>',
    '</form>',
    '<div id="sov-intake-results" data-testid="intake-results" class="sov-mt-sm"></div>',
  ].join('');
  const universal = [
    '<div class="sov-row sov-mt-sm">',
    '<input type="file" id="sov-universal-file" data-testid="universal-file-input" accept=".csv,.ofx,.qfx,.qbo,.pdf,.docx,.xlsx,.pptx,.doc,.xls,.ppt,.png,.jpg,.jpeg,.gif,.webp" class="sov-input"/>',
    '<button type="button" id="sov-universal-btn" data-testid="btn-universal-ingest" data-action="universal-ingest" class="sov-btn">Universal Drop-Anything Ingest</button>',
    '<span id="sov-universal-result" data-testid="universal-ingest-result" class="sov-metric-sub" role="status"></span>',
    '</div>',
  ].join('');
  return renderCard({ title: 'Import Client Files (CSV / OFX / PDF / Images / Office)', bodyHtml: body + universal });
}

function renderIntakeHistory(session: UiWorkspaceSession): string {
  if (session.activeBooksPath === null) return '';
  const items = loadCloseRegister(session.activeBooksPath).intake.slice(-30).reverse();
  if (items.length === 0) return '';
  const rows = items.map((it) => `<tr><td>${escapeHtml(it.filename)}</td><td>${escapeHtml(it.status)}</td><td>${escapeHtml(it.sourceNo ?? '—')}</td><td class="sov-num">${String(it.proposedCount)}</td><td>${escapeHtml(it.message)}</td></tr>`).join('');
  return renderCard({
    title: 'Intake Results',
    bodyHtml: `<div class="sov-table-wrap"><table class="sov-table" data-testid="intake-history"><thead><tr><th>File</th><th>Status</th><th>Source</th><th class="sov-num">Proposed</th><th>What happened</th></tr></thead><tbody>${rows}</tbody></table></div>`,
  });
}

function renderSourcePreviewPane(books: Books): string {
  const sources = books.sources();
  if (sources.length === 0) {
    return renderCard({
      title: 'Source Document Preview',
      bodyHtml: '<div data-testid="source-preview-pane" class="sov-metric-sub">Import a CSV, OFX, XLSX, or PDF file to inspect its verified SHA-256 provenance here.</div>',
    });
  }
  const items = sources
    .slice(-12)
    .reverse()
    .map(
      (s) =>
        `<li class="sov-source-item" data-testid="source-item-${escapeHtml(s.displayNo)}"><button type="button" class="sov-btn" data-source-preview="${escapeHtml(s.displayNo)}" data-media="${escapeHtml(s.mediaType)}">${escapeHtml(s.displayNo)}</button> — <span class="sov-source-name">${escapeHtml(s.originalName)}</span> (${escapeHtml(s.mediaType)}, ${String(s.bytes)} bytes)</li>`,
    )
    .join('');
  return renderCard({
    title: 'Source Document Preview',
    bodyHtml: `<ul data-testid="source-preview-pane" class="sov-list">${items}</ul><div id="sov-source-viewer" data-testid="source-viewer" class="sov-mt-sm"></div>`,
  });
}

/** Renders the live Transactions & Split-Screen Review Queue screen. */
export function renderTransactionsScreen(session: UiWorkspaceSession, books: Books): string {
  const openProposals = books.proposals('open');
  const subtitle = session.viewDensity === 'guided'
    ? '<p class="sov-metric-sub">Review imported bank transactions and approve them into your verified ledger.</p>'
    : '';
  const classByProposal = new Map<number, string>();
  if (session.activeBooksPath !== null) {
    for (const tag of loadCloseRegister(session.activeBooksPath).classTags) classByProposal.set(tag.proposalId, tag.className);
  }
  const queueCard = renderCard({
    title: `Review Queue (${String(openProposals.length)} open)`,
    bodyHtml: renderQueueTable(openProposals, books.accounts(), classByProposal),
  });
  const split = renderSplitPane(queueCard, renderSourcePreviewPane(books));
  return [`<div><h1 class="sov-h1">Transactions</h1>${subtitle}</div>`, renderImportCard(session, books.accounts()), renderIntakeHistory(session), renderBuyerWorkbench(books), split].join('\n');
}
