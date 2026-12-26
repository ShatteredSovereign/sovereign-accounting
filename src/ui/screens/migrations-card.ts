/**
 * Plain-language Zero-Re-Key Migration Importer card for `sa ui`.
 * Strictly CSP-safe (zero inline style= or onclick=).
 */
import { renderCard } from '../design-system/index.ts';

/** Renders the Switch From QuickBooks / Xero / Wave migration card. */
export function renderMigrationsCard(): string {
  const controls = [
    '<p class="sov-metric-sub">Bring over your accounts and history from QuickBooks Desktop (IIF), QuickBooks Online, Xero, Wave, or a Trial Balance CSV without re-typing a single number. Always preview first; importing the same file twice safely skips duplicates.</p>',
    '<div class="sov-row sov-mt-sm">',
    '<select id="sov-mig-source" data-testid="migrations-source" class="sov-select" aria-label="Migration source">',
    '<option value="qbo-iif">QuickBooks Desktop (.IIF)</option>',
    '<option value="qbo-csv">QuickBooks Online (.CSV)</option>',
    '<option value="xero-csv">Xero (.CSV)</option>',
    '<option value="wave-csv">Wave (.CSV)</option>',
    '<option value="trial-balance">Opening Trial Balance (.CSV)</option>',
    '</select>',
    '<textarea id="sov-mig-content" data-testid="migrations-content" class="sov-input" rows="3" placeholder="Paste export text here to preview or import..." aria-label="Migration file text"></textarea>',
    '<button type="button" class="sov-btn" data-action="migrations-preview" data-testid="migrations-preview-btn">Preview Import</button>',
    '<button type="button" class="sov-btn sov-btn-primary" data-action="migrations-import" data-testid="migrations-import-btn">Import Into Books</button>',
    '</div>',
    '<div id="sov-migrations-result" data-testid="migrations-result" class="sov-metric-sub sov-mt-sm" role="status"></div>',
  ].join('');
  return `<div data-testid="migrations-card">${renderCard({ title: 'Switch From QuickBooks, Xero, or Wave', bodyHtml: controls })}</div>`;
}
