/**
 * User-Chosen Storage, Read-Only Workpaper Mounts & 20-Year Streaming Whole-Folder Legacy Ingestion screen.
 */
import { loadStorageConfig, readIngestedIndex, readLastIngestionSummary, type IngestedDocRecord, type IngestionSummary, type StorageConfig } from '../../ingestion/index.ts';
import { escapeHtml, renderBadge, renderCard } from '../design-system/index.ts';
import type { UiWorkspaceSession } from '../workspace-state.ts';

const INGESTION_PAGE_SIZE = 15;

function basenameOf(logicalPath: string): string {
  const parts = logicalPath.replace(/\\/g, '/').split('/').filter((part) => part.length > 0);
  return parts[parts.length - 1] ?? logicalPath;
}

/** Years present on indexed documents, newest first, ignoring rows with no year. */
export function indexedDocumentYears(indexed: readonly { readonly taxYear: number | null }[]): readonly number[] {
  const years = new Set<number>();
  for (const doc of indexed) {
    if (doc.taxYear !== null) years.add(doc.taxYear);
  }
  return [...years].sort((a, b) => b - a);
}

/** Status line for the ingestion page: indexed total first, then last-scan deltas and years. */
export function formatIngestionSummary(
  summary: IngestionSummary | null,
  indexed: readonly { readonly taxYear: number | null }[],
): string {
  if (summary === null && indexed.length === 0) return '';
  const noun = indexed.length === 1 ? 'document' : 'documents';
  const years = indexedDocumentYears(indexed);
  const yearPart = years.length === 0 ? '' : ` · years: ${years.join(', ')}`;
  if (summary === null) return `${String(indexed.length)} indexed ${noun}${yearPart}`;
  return `${String(indexed.length)} indexed ${noun} (${String(summary.newlyIngested)} new on last scan, ${String(summary.skippedMedia)} skipped)${yearPart}`;
}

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
  const newestFirst = [...indexed].reverse();
  const docRows = newestFirst
    .map((d, i) => {
      const hidden = i >= INGESTION_PAGE_SIZE ? ' hidden' : '';
      const year = d.taxYear === null ? '—' : String(d.taxYear);
      return `<tr data-ingest-row="${String(i)}"${hidden}><td>${escapeHtml(basenameOf(d.logicalPath))}</td><td>${escapeHtml(d.docCategory)}</td><td data-testid="ingestion-year">${year}</td><td>${escapeHtml(d.clientSlug)}</td><td><code>${escapeHtml(d.logicalPath)}</code></td></tr>`;
    })
    .join('');
  const showAll = indexed.length > INGESTION_PAGE_SIZE
    ? `<button type="button" class="sov-btn sov-mt-sm" data-testid="btn-ingestion-show-all" data-action="ingestion-show-all">Show all (${String(indexed.length)})</button>`
    : '';
  return renderCard({
    title: 'Rebuilt Legacy Document Index (Newest First)',
    bodyHtml: `<div class="sov-table-wrap sov-ingestion-table-wrap"><table class="sov-table" data-testid="ingestion-index-table"><thead><tr><th>Filename</th><th>Category</th><th>Year</th><th>Client</th><th>Logical Path</th></tr></thead><tbody>${docRows}</tbody></table></div>${showAll}`,
  });
}

/** Renders the Storage & Whole-Folder Legacy Ingestion page. */
export function renderIngestionScreen(session: UiWorkspaceSession): string {
  const storage = loadStorageConfig(session.dataDir);
  const indexed = readIngestedIndex(session.dataDir);
  const lastSummary = readLastIngestionSummary(session.dataDir);
  const summaryText = formatIngestionSummary(lastSummary, indexed);
  const ingestCard = renderCard({
    title: '20-Year Streaming Whole-Folder Legacy Ingestion',
    actionsHtml: `<span data-testid="ingestion-docs-indexed">${renderBadge(`${indexed.length} docs indexed`, 'ok')}</span>`,
    bodyHtml: [
      '<p class="sov-metric-sub">Point at an entire legacy client folder tree (including nested .zip archives). Streams files with flat RAM, SHA-256 deduplicates blobs on disk, runs newest-years-first, and checkpoints every file for idempotent resume.</p>',
      '<div class="sov-row">',
      '<input id="sov-ingestion-source" data-testid="ingestion-source-input" class="sov-input sov-flex-1" placeholder="Path to legacy client archive folder"/>',
      '<button type="button" class="sov-btn sov-btn-primary" data-testid="btn-run-ingestion" data-action="run-ingestion">Run Whole-Folder Ingestion</button>',
      '</div>',
      `<div id="sov-ingestion-summary" data-testid="ingestion-summary" class="sov-metric-sub sov-mt-sm" role="status">${escapeHtml(summaryText)}</div>`,
    ].join(''),
  });
  return [
    '<div><h1 class="sov-h1">Storage &amp; Legacy Ingestion</h1><p class="sov-metric-sub">Manage your external Data Folder, read-only Workpaper Mounts, and streaming 20-year archive ingestion.</p></div>',
    renderStorageCard(storage),
    ingestCard,
    renderIngestedIndexCard(indexed),
  ].join('\n');
}
