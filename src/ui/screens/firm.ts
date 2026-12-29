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
import { renderAssuranceCard } from './assurance-card.ts';
import { renderCostingCard } from './costing-card.ts';
import { renderMigrationsCard } from './migrations-card.ts';
import { renderPayrollCard } from './payroll-card.ts';
import { loadModuleRegistryState } from '../../modules/index.ts';
import { renderStorageGraphCards } from './storage-graph-cards.ts';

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
      { text: formatMoney(row.priorBalanceCents, { grouping: true }), numeric: true },
      { text: formatMoney(row.currentBalanceCents, { grouping: true }), numeric: true },
      { text: formatMoney(row.varianceCents, { grouping: true }), numeric: true },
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


function renderBinderSearchCard(): string {
  return renderCard({
    title: 'Client Binder Hybrid Search (Sovereign RAG)',
    bodyHtml: [
      '<p class="sov-metric-sub">Search across imported bank statements, journal memos, PDFs, and Office workpapers with SHA-256 citations.</p>',
      '<div class="sov-row">',
      '<input type="search" id="sov-binder-query" data-testid="binder-search-input" placeholder="Search vendor, memo, or workpaper..." class="sov-input"/>',
      '<button type="button" class="sov-btn sov-btn-primary" data-testid="btn-binder-search" data-action="binder-search">Search Binder</button>',
      '</div>',
      '<div id="sov-binder-results" data-testid="binder-search-results" class="sov-metric-sub sov-mt-sm" role="status"></div>',
    ].join(''),
  });
}

function renderTaxBridgeCard(): string {
  return renderCard({
    title: '1-Click Tax Export Handoff & Sovereign Suite',
    bodyHtml: [
      '<p class="sov-metric-sub">Generate sealed sovereign.tax-handoff.v1 with TXF v042, Schedule C, and Form 8949 preview, or inspect integrated Sovereign suite modules.</p>',
      '<div class="sov-row">',
      '<button type="button" class="sov-btn sov-btn-primary" data-testid="btn-tax-handoff" data-action="tax-handoff">Generate Tax Handoff Preview</button>',
      '<button type="button" class="sov-btn" data-testid="btn-suite-status" data-action="suite-status">Check Suite Modules</button>',
      '</div>',
      '<pre id="sov-tax-handoff-preview" data-testid="tax-handoff-preview" class="sov-metric-sub sov-mt-sm"></pre>',
      '<div id="sov-suite-status-panel" data-testid="suite-status-panel" class="sov-metric-sub sov-mt-sm" role="status"></div>',
    ].join(''),
  });
}

function renderGlBatchImportCard(): string {
  return renderCard({
    title: 'Import Module GL Batch (sovereign.gl-batch.v1)',
    bodyHtml: [
      '<p class="sov-metric-sub">Import balanced double-entry GL packets from Sovereign Payroll or Fixed Assets with automatic duplicate-batch protection.</p>',
      '<textarea id="sov-gl-batch-json" data-testid="gl-batch-json-input" class="sov-input" rows="4" placeholder="Paste sovereign.gl-batch.v1 or sovereign.gl-journal.v1 JSON..."></textarea>',
      '<div class="sov-row sov-mt-sm">',
      '<button type="button" class="sov-btn sov-btn-primary" data-testid="btn-import-gl-batch" data-action="import-gl-batch">Import GL Batch</button>',
      '</div>',
      '<div id="sov-gl-batch-status" data-testid="gl-batch-status" class="sov-metric-sub sov-mt-sm" role="status"></div>',
    ].join(''),
  });
}

function renderBundleCard(): string {
  return renderCard({
    title: 'Tamper-Evident Accountant Audit Bundle',
    bodyHtml: [
      '<p class="sov-metric-sub">Package your verified SQLite books, Excel workbook, 6-col Trial Balance, Tax Handoff, and SHA-256 manifest.</p>',
      '<div class="sov-row">',
      '<button type="button" class="sov-btn sov-btn-primary" data-testid="btn-create-bundle" data-action="create-bundle">Create Audit Bundle</button>',
      '<button type="button" class="sov-btn" data-testid="btn-verify-bundle" data-action="verify-bundle">Verify Latest Bundle</button>',
      '</div>',
      '<div id="sov-bundle-status" data-testid="bundle-status" class="sov-metric-sub sov-mt-sm" role="status"></div>',
    ].join(''),
  });
}

function renderTaxPrepCard(year: number): string {
  const yearStr = escapeHtml(String(year));
  return `<div data-testid="tax-prep-card">${renderCard({
    title: 'Sovereign Tax Prep (sovereign.tax-prep.v1)',
    bodyHtml: [
      `<p class="sov-metric-sub">Prepare TY ${yearStr} Federal Form 1040, Schedule C, and Louisiana IT-540 returns locally with MeF XML export and Form 8879 e-sign tracking.</p>`,
      '<div class="sov-row">',
      '<a class="sov-btn sov-btn-primary" href="/api/export/tax-handoff" data-testid="btn-tax-prep-handoff">Export Tax Handoff (.json)</a>',
      '<a class="sov-btn" href="/reports" data-testid="btn-tax-prep-reports">Open Reports &amp; Tax Packet</a>',
      '</div>',
      '<p class="sov-metric-sub sov-mt-sm">Sovereign Tax Prep can also be used on its own with the same saved data.</p>',
    ].join(''),
  })}</div>`;
}

function renderOptionalFirmCards(
  session: UiWorkspaceSession,
  books: Books,
  modState: Readonly<Record<string, boolean>>,
  year: number,
): string[] {
  const cards: string[] = [];
  if (session.viewDensity !== 'guided') {
    if (modState['time-billing']) cards.push(renderCostingCard(session));
    if (modState['local-payroll']) cards.push(renderPayrollCard(session.activeBooksPath));
    cards.push(renderMigrationsCard());
  }
  if (session.viewDensity === 'cpa') cards.push(renderAssuranceCard(session, books));
  if (modState['tax-export']) cards.push(renderTaxBridgeCard());
  if (modState['tax-prep']) cards.push(renderTaxPrepCard(year));
  return cards;
}

/** Renders the live Firm Binder screen (Proforma/SALY, Organizer, Checklists, and Audit Bundle). */
export function renderFirmScreen(session: UiWorkspaceSession, books: Books): string {
  const year = session.contextBus.getState().taxYear;
  const modState = loadModuleRegistryState(session.dataDir).enabled;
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
    '<div><h1 class="sov-h1">Firm Binder</h1><p class="sov-metric-sub">Proforma SALY, Annual Client Organizer, Entity Checklists, and Tamper-Evident Audit Bundles.</p></div>',
    renderGlBatchImportCard(),
    renderBundleCard(),
    renderBinderSearchCard(),
    ...renderStorageGraphCards(session, books),
    ...renderOptionalFirmCards(session, books, modState, year),
    checklistCard,
    renderSalyCard(proforma, books, year),
    renderOrganizerCard(proforma, year),
  ].join('\n');
}

