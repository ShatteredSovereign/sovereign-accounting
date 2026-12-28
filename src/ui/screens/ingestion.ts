/**
 * User-Chosen Storage, Read-Only Workpaper Mounts & 20-Year Streaming Whole-Folder Legacy Ingestion screen.
 */
import { loadStorageConfig, readIngestedIndex, type IngestedDocRecord, type StorageConfig } from '../../ingestion/index.ts';
import { escapeHtml, renderBadge, renderCard } from '../design-system/index.ts';
import type { UiWorkspaceSession } from '../workspace-state.ts';

function renderStorageCard(storage: StorageConfig): string {
  const mountList =
    storage.workpaperMounts.length === 0
      ? '<p class="sov-metric-sub">No read-only workpaper mounts configured yet.</p>'
      : `<ul>${storage.workpaperMounts.map((m) => `<li><strong>${escapeHtml(m.label)}</strong> — <code>${escapeHtml(m.rootPath)}</code> (read-only)</li>`).join('')}</ul>`;
  return renderCard({
    title: 'User-Chosen Data Folder & Read-Only Workpaper Mounts',
    actionsHtml: renderBadge(`${storage.workpaperMounts.length} mounts`, 'accent'),
    bodyHtml: [
      `<p class="sov-metric-sub">Active Data Folder (kept outside app install directory): <code data-testid="active-data-dir">${escapeHtml(storage.dataDir)}</code></p>`,
      '<div class="sov-row sov-mb-sm">',
      '<input id="sov-mount-label" data-testid="mount-label-input" class="sov-input" placeholder="Mount label (e.g. Archive Drive)"/>',
      '<input id="sov-mount-path" data-testid="mount-path-input" class="sov-input" placeholder="Absolute read-only folder path"/>',
      '<button type="button" class="sov-btn" data-testid="btn-add-mount" data-action="add-mount">Add Read-Only Mount</button>',
      '</div>',
      mountList,
    ].join(''),
  });
}

function renderIngestedIndexCard(indexed: readonly IngestedDocRecord[]): string {
  if (indexed.length === 0) {
    return renderCard({
      title: 'Rebuilt Legacy Document Index (Newest First)',
      bodyHtml: '<p class="sov-metric-sub">No legacy folders ingested yet.</p>',
    });
  }
  const docRows = indexed
    .slice(-15)
    .reverse()
    .map(
      (d) =>
        `<tr><td>${d.taxYear === null ? '—' : String(d.taxYear)}</td><td>${escapeHtml(d.clientSlug)}</td><td>${escapeHtml(d.docCategory)}</td><td><code>${escapeHtml(d.logicalPath)}</code></td></tr>`,
    )
    .join('');
  return renderCard({
    title: 'Rebuilt Legacy Document Index (Newest First)',
    bodyHtml: `<div class="sov-table-wrap"><table class="sov-table" data-testid="ingestion-index-table"><thead><tr><th>Year</th><th>Client</th><th>Category</th><th>Logical Path</th></tr></thead><tbody>${docRows}</tbody></table></div>`,
  });
}

/** Renders the Storage & Whole-Folder Legacy Ingestion page. */
export function renderIngestionScreen(session: UiWorkspaceSession): string {
  const storage = loadStorageConfig(session.dataDir);
  const indexed = readIngestedIndex(session.dataDir);
  const ingestCard = renderCard({
    title: '20-Year Streaming Whole-Folder Legacy Ingestion',
    actionsHtml: `<span data-testid="ingestion-docs-indexed">${renderBadge(`${indexed.length} docs indexed`, 'ok')}</span>`,
    bodyHtml: [
      '<p class="sov-metric-sub">Point at an entire legacy client folder tree (including nested .zip archives). Streams files with flat RAM, SHA-256 deduplicates blobs on disk, runs newest-years-first, and checkpoints every file for idempotent resume.</p>',
      '<div class="sov-row">',
      '<input id="sov-ingestion-source" data-testid="ingestion-source-input" class="sov-input sov-flex-1" placeholder="Path to legacy client archive folder"/>',
      '<button type="button" class="sov-btn sov-btn-primary" data-testid="btn-run-ingestion" data-action="run-ingestion">Run Whole-Folder Ingestion</button>',
      '</div>',
      '<div id="sov-ingestion-summary" data-testid="ingestion-summary" class="sov-metric-sub sov-mt-sm" role="status"></div>',
    ].join(''),
  });
  return [
    '<div><h1 class="sov-h1">Storage &amp; Legacy Ingestion</h1><p class="sov-metric-sub">Manage your external Data Folder, read-only Workpaper Mounts, and streaming 20-year archive ingestion.</p></div>',
    renderStorageCard(storage),
    ingestCard,
    renderIngestedIndexCard(indexed),
  ].join('\n');
}
