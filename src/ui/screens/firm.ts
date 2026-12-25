/**
 * P6 Firm Binder & Backup/Settings screen wired to Proforma/SALY, Organizer, Checklists, and Audit Bundle.
 */
import { Books, formatMoney } from '../../core/index.ts';
import {
  buildProformaPackage,
  evaluateEntityChecklist,
  generateClientOrganizer,
  listChecklistEntityTypes,
  recordChecklistSignoff,
  rollforwardSaly,
  summarizeOrganizerStatus,
  type ChecklistBinder,
  type EvaluatedChecklistItem,
  type ProformaPackage,
} from '../../firm/index.ts';
import { escapeHtml, renderCard, renderChecklistItem, renderDataTable } from '../design-system/index.ts';
import type { UiWorkspaceSession } from '../workspace-state.ts';

function buildLiveChecklistBinder(session: UiWorkspaceSession, books: Books): ChecklistBinder {
  let binder = evaluateEntityChecklist(books, session.checklistEntity, {
    taxYear: new Date().getUTCFullYear(),
  });
  for (const rec of session.checklistSignoffs.values()) {
    if (binder.items.some((i) => i.id === rec.itemId)) {
      binder = recordChecklistSignoff(binder, {
        itemId: rec.itemId,
        answer: rec.answer,
        role: 'preparer',
        actor: rec.signedBy,
        notes: rec.note,
      });
    }
  }
  return binder;
}

function buildCurrentProforma(session: UiWorkspaceSession, books: Books, year: number): ProformaPackage {
  const status = books.status();
  const tb = books.trialBalance();
  return buildProformaPackage({
    clientId: status.name.toLowerCase().replace(/[^a-z0-9]+/g, '-') || 'client',
    clientName: status.name,
    tier: session.activeTier,
    priorYear: year - 1,
    generatedAt: new Date().toISOString(),
    booksHeadHash: status.head.hash,
    accounts: tb.rows.map((r) => ({
      account: r.account,
      name: r.name,
      class: r.class,
      priorBalanceCents: r.balanceCents,
      fsGroup: r.class,
      taxLine: 'Unmapped',
      leadSheetRef: null,
    })),
    payerShells: [],
    recurringAjeTemplates: [],
    carryforwardSchedules: [],
    leadSheets: [],
  });
}

function renderSalyCard(proforma: ProformaPackage, books: Books, year: number): string {
  const tb = books.trialBalance();
  const saly = rollforwardSaly(proforma, {
    currentYear: year,
    currentBalances: tb.rows.map((r) => ({ account: r.account, name: r.name, class: r.class, balanceCents: r.balanceCents })),
    receivedPayerIds: [],
  });
  const salyTable = renderDataTable({
    columns: [
      { label: 'Account' },
      { label: `Prior Year (${String(year - 1)} SALY)`, numeric: true },
      { label: `Current (${String(year)})`, numeric: true },
      { label: 'Variance', numeric: true },
    ],
    rows: saly.rows.slice(0, 10).map((row) => [
      { text: `${row.account} ${row.name}` },
      { text: formatMoney(row.priorBalanceCents), numeric: true },
      { text: formatMoney(row.currentBalanceCents), numeric: true },
      { text: formatMoney(row.varianceCents), numeric: true },
    ]),
    emptyMessage: 'Post entries to compare prior-year SALY blue numbers against current year.',
  });
  return renderCard({ title: 'Proforma / SALY Comparison', bodyHtml: salyTable });
}

function renderOrganizerCard(proforma: ProformaPackage, year: number): string {
  const organizer = generateClientOrganizer(proforma, { taxYear: year });
  const summary = summarizeOrganizerStatus(organizer);
  return renderCard({
    title: `Annual Client Organizer (${String(summary.receivedDocs)}/${String(summary.totalDocs)} Docs Received)`,
    bodyHtml: [
      '<p class="sov-metric-sub">Generate a zero-JS, offline printable Client Organizer packet from your prior-year Proforma.</p>',
      '<a class="sov-btn sov-btn-primary" data-testid="btn-export-organizer" href="/api/export?format=organizer">Download Printable Organizer (.html)</a>',
    ].join(''),
  });
}

function renderChecklistRow(item: EvaluatedChecklistItem): string {
  const btn = `<button type="button" class="sov-btn" data-testid="checklist-signoff-${escapeHtml(item.id)}" data-action="checklist-signoff" data-id="${escapeHtml(item.id)}">Sign Off</button>`;
  const statusLabel = item.answer ?? (item.triggered ? 'triggered' : 'pending');
  const tone = item.answer === 'yes' || item.answer === 'na' ? 'ok' : item.triggered ? 'warn' : 'neutral';
  return renderChecklistItem({
    id: item.id,
    title: `[${item.id}] ${item.title}`,
    detail: item.triggered ? item.triggerReason : item.prompt,
    statusLabel,
    tone,
    controlsHtml: btn,
  });
}

function renderBundleCard(): string {
  return renderCard({
    title: 'Tamper-Evident Accountant Audit Bundle',
    bodyHtml: [
      '<p class="sov-metric-sub">Package your verified SQLite books, Excel workbook, 6-col Trial Balance, Tax Handoff, and SHA-256 manifest.</p>',
      '<div style="display:flex;gap:8px;flex-wrap:wrap">',
      '<button type="button" class="sov-btn sov-btn-primary" data-testid="btn-create-bundle" data-action="create-bundle">Create Audit Bundle</button>',
      '<button type="button" class="sov-btn" data-testid="btn-verify-bundle" data-action="verify-bundle">Verify Latest Bundle</button>',
      '</div>',
      '<div id="sov-bundle-status" data-testid="bundle-status" class="sov-metric-sub" role="status" style="margin-top:8px"></div>',
    ].join(''),
  });
}

/** Renders the live Firm Binder screen (Proforma/SALY, Organizer, Checklists, and Audit Bundle). */
export function renderFirmScreen(session: UiWorkspaceSession, books: Books): string {
  const year = new Date().getUTCFullYear();
  const binder = buildLiveChecklistBinder(session, books);
  const proforma = buildCurrentProforma(session, books, year);
  const entityOptions = listChecklistEntityTypes()
    .map((e) => `<option value="${escapeHtml(e)}"${e === session.checklistEntity ? ' selected' : ''}>${escapeHtml(e.toUpperCase())}</option>`)
    .join('');
  const checklistCard = renderCard({
    title: `Entity Close, Credits & Elections Checklist (${escapeHtml(session.checklistEntity.toUpperCase())})`,
    actionsHtml: `<select data-testid="checklist-entity-select" class="sov-select" aria-label="Entity type">${entityOptions}</select>`,
    bodyHtml: binder.items.slice(0, 10).map(renderChecklistRow).join(''),
  });

  return [
    '<div><h1 style="margin:0 0 4px">Firm Binder</h1><p class="sov-metric-sub">Proforma SALY, Annual Client Organizer, Entity Checklists, and Tamper-Evident Audit Bundles.</p></div>',
    renderBundleCard(),
    checklistCard,
    renderSalyCard(proforma, books, year),
    renderOrganizerCard(proforma, year),
  ].join('\n');
}

/** Renders the Backup & Settings screen (including portable bundle + view density controls). */
export function renderSettingsScreen(session: UiWorkspaceSession): string {
  const densityCard = renderCard({
    title: 'Workspace Mode & View Density',
    bodyHtml: [
      `<p class="sov-metric-sub">Current entity tier: <strong>${escapeHtml(session.activeTier)}</strong> | Active view density: <strong>${escapeHtml(session.viewDensity)}</strong></p>`,
      '<p class="sov-metric-sub">Switch between Guided (plain-English helpers), Standard (clean QuickBooks-style), and CPA (full firm workstation) anytime from the top bar.</p>',
      '<div style="display:flex;gap:8px;flex-wrap:wrap">',
      '<a class="sov-btn" data-testid="btn-new-books" href="/setup">Create New Books</a>',
      '<button type="button" class="sov-btn sov-btn-primary" data-testid="btn-settings-bundle" data-action="create-bundle">Create Local Backup Bundle</button>',
      '</div>',
      '<div id="sov-bundle-status" data-testid="bundle-status" class="sov-metric-sub" role="status" style="margin-top:8px"></div>',
    ].join(''),
  });
  return ['<div><h1 style="margin:0 0 4px">Backup &amp; Settings</h1></div>', densityCard].join('\n');
}
