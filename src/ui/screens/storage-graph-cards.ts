/**
 * /firm UI cards for Round 4:
 * 1) Backup-Compatible Storage & Atomic SQLite Snapshots
 * 2) Per-Client Single-File Workpaper Revisioning & Owner-Only Trash
 * 3) Flexible Firm Client Numbering & Date-Bounded Relationship Graph
 */
import { join, resolve } from 'node:path';
import { listSnapshots } from '../../backup/index.ts';
import { loadClientGraph } from '../../client-graph/index.ts';
import { listOwnerTrash, listWorkpapers } from '../../workpapers/index.ts';
import { escapeHtml, renderCard, renderDataTable } from '../design-system/index.ts';
import type { Books } from '../../core/index.ts';
import type { UiWorkspaceSession } from '../workspace-state.ts';
import { renderKnowledgeGraphCard } from './kg-card.ts';
import { renderSigningCard } from './signing-card.ts';

/** Renders the Snapshots & Hardware Recovery card on /firm. */
export function renderBackupRecoveryCard(session: UiWorkspaceSession): string {
  const snapshotsDir = join(resolve(session.dataDir), 'snapshots');
  const snapshots = listSnapshots(session.dataDir);
  const tableHtml = renderDataTable({
    columns: [
      { label: 'Snapshot ID' },
      { label: 'Created (UTC)' },
      { label: 'Trigger' },
      { label: 'Head Seq', numeric: true },
      { label: 'SHA-256 (prefix)' },
    ],
    rows: snapshots.slice(-5).reverse().map((s) => [
      { text: s.id },
      { text: s.createdAt },
      { text: s.trigger },
      { text: String(s.booksHeadSeq), numeric: true },
      { text: s.sha256.slice(0, 16) },
    ]),
    emptyMessage: 'No atomic snapshots yet. Create one before nightly firm backups run.',
  });
  return `<div data-testid="backup-recovery-card">${renderCard({
    title: `Snapshots & Hardware Recovery (${String(snapshots.length)} saved)`,
    bodyHtml: [
      `<p class="sov-metric-sub">Plain folder: <code>${escapeHtml(snapshotsDir)}</code> · Zero DPAPI / hardware lock-in · Self-contained <code>VACUUM INTO</code> snapshots.</p>`,
      tableHtml,
      '<div class="sov-row sov-mt-sm">',
      '<button type="button" class="sov-btn sov-btn-primary" data-testid="btn-create-snapshot" data-action="create-snapshot">Create Atomic Snapshot</button>',
      '<button type="button" class="sov-btn" data-testid="btn-verify-snapshot" data-action="verify-snapshot">Verify Latest Snapshot</button>',
      '</div>',
      '<div id="sov-snapshot-status" data-testid="snapshot-status" class="sov-metric-sub sov-mt-sm" role="status"></div>',
    ].join(''),
  })}</div>`;
}

/** Renders the Workpaper History & Owner-Only Trash card on /firm. */
export function renderWorkpapersCard(session: UiWorkspaceSession): string {
  const clientUuid = session.contextBus.getState().activeCompanyId || 'default-client';
  const safeClient = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(clientUuid) ? clientUuid : 'default-client';
  const items = listWorkpapers(session.dataDir, safeClient);
  const trash = listOwnerTrash(session.dataDir, safeClient);
  const tableHtml = renderDataTable({
    columns: [
      { label: 'Workpaper Path' },
      { label: 'Version' },
      { label: 'State' },
      { label: 'Updated By' },
    ],
    rows: items.slice(0, 8).map((w) => [
      { text: w.relativePath },
      { text: `v${String(w.currentVersion)}` },
      { text: w.deleted ? `Owner Trash (${w.deletedBy ?? 'staff'})` : 'Active' },
      { text: w.updatedBy },
    ]),
    emptyMessage: 'No client workpapers recorded yet. Save a workpaper below to start SHA-256 revision history.',
  });
  return `<div data-testid="workpapers-card">${renderCard({
    title: `Workpaper History & Owner Trash (${String(items.length)} files · ${String(trash.length)} in Trash)`,
    bodyHtml: [
      `<p class="sov-metric-sub">Client folder: <code>clients/${escapeHtml(safeClient)}/workpapers/</code> · Staff deletes move to owner-only Trash; owners restore single files in one click.</p>`,
      tableHtml,
      '<div class="sov-row sov-mt-sm">',
      `<input id="sov-wp-client" type="hidden" value="${escapeHtml(safeClient)}" />`,
      '<input id="sov-wp-path" data-testid="wp-path-input" class="sov-input" placeholder="2026/depreciation-schedule.csv" />',
      '<input id="sov-wp-content" data-testid="wp-content-input" class="sov-input" placeholder="Workpaper contents or note..." />',
      '</div>',
      '<div class="sov-row sov-mt-sm">',
      '<button type="button" class="sov-btn sov-btn-primary" data-testid="btn-wp-save" data-action="wp-save">Save Revision</button>',
      '<button type="button" class="sov-btn" data-testid="btn-wp-delete" data-action="wp-delete">Soft-Delete to Trash</button>',
      '<button type="button" class="sov-btn" data-testid="btn-wp-restore" data-action="wp-restore">Owner Restore (In-Place)</button>',
      '</div>',
      '<div id="sov-wp-status" data-testid="wp-status" class="sov-metric-sub sov-mt-sm" role="status"></div>',
    ].join(''),
  })}</div>`;
}

/** Renders the Client Numbers & Relationship Graph card on /firm. */
export function renderClientGraphCard(session: UiWorkspaceSession): string {
  const graph = loadClientGraph(session.dataDir);
  const byId = new Map(graph.clients.map((c) => [c.uuid, c.clientNumber]));
  const clientTable = renderDataTable({
    columns: [
      { label: 'Client #' },
      { label: 'Display Name' },
      { label: 'Entity Kind' },
      { label: 'External Aliases' },
    ],
    rows: graph.clients.slice(0, 8).map((c) => [
      { text: c.clientNumber },
      { text: c.displayName },
      { text: c.entityKind },
      { text: c.externalAliases.map((a) => `${a.system}:${a.externalId}`).join(', ') || '—' },
    ]),
    emptyMessage: 'No firm clients registered yet. Add client numbers like 1234, 1234a, or 1234-01 below.',
  });
  const linkSummary = graph.links.length > 0
    ? `<p class="sov-metric-sub sov-mt-sm">Active links (${String(graph.links.length)}): ${graph.links.slice(0, 4).map((l) => `${byId.get(l.fromClientUuid) ?? l.fromClientUuid} ${l.kind} ${byId.get(l.toClientUuid) ?? l.toClientUuid} (${l.effectiveFromYear}-${l.effectiveToYear ?? 'open'})`).join(' · ')}</p>`
    : '<p class="sov-metric-sub sov-mt-sm">Link dependents (e.g. 1234a -> 1234) or parent/subsidiary ownership % with tax-year effective dates.</p>';

  return `<div data-testid="client-graph-card">${renderCard({
    title: `Client Numbers & Relationship Graph (${String(graph.clients.length)} clients · ${String(graph.links.length)} links)`,
    bodyHtml: [
      clientTable,
      linkSummary,
      '<div class="sov-row sov-mt-sm">',
      '<input id="sov-cg-number" data-testid="cg-number-input" class="sov-input" placeholder="Client # (e.g. 1234a)" />',
      '<input id="sov-cg-name" data-testid="cg-name-input" class="sov-input" placeholder="Display Name" />',
      '<select id="sov-cg-kind" data-testid="cg-kind-select" class="sov-select"><option value="individual">Individual</option><option value="llc">LLC</option><option value="s_corp">S-Corp</option><option value="partnership">Partnership</option><option value="corporation">Corporation</option></select>',
      '<button type="button" class="sov-btn sov-btn-primary" data-testid="btn-cg-register" data-action="cg-register">Register Client</button>',
      '</div>',
      '<div id="sov-cg-status" data-testid="cg-status" class="sov-metric-sub sov-mt-sm" role="status"></div>',
    ].join(''),
  })}</div>`;
}

/** Renders Round 4 storage/client-graph cards plus the Firm Knowledge Graph card for /firm. */
export function renderStorageGraphCards(session: UiWorkspaceSession, books: Books): readonly string[] {
  return [
    renderSigningCard(session),
    renderBackupRecoveryCard(session),
    renderWorkpapersCard(session),
    renderClientGraphCard(session),
    renderKnowledgeGraphCard(session, books),
  ];
}
