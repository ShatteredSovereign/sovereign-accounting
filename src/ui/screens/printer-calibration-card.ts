/**
 * UI panel for Local-First Printer Profiles, Check-Stock Templates,
 * Fine-Grained X/Y Offset Calibration (mm / pt), and Plain-Paper Alignment Test Pages.
 */
import { listPrinterProfiles, renderAlignmentTestSvg } from '../../printer/index.ts';
import { renderBadge, renderCard, renderDataTable } from '../design-system/index.ts';
import type { UiWorkspaceSession } from '../workspace-state.ts';

function renderProfileEditorForm(): string {
  return [
    '<div class="sov-stack-sm">',
    '<input id="sov-printer-name" data-testid="printer-name-input" class="sov-input" placeholder="Profile Name (e.g. HP LaserJet Pro — Top Check)"/>',
    '<div class="sov-row">',
    '<label class="sov-flex-1">Document Type <select id="sov-printer-doctype" data-testid="printer-doctype-select" class="sov-select"><option value="payroll-check">payroll-check</option><option value="irs-w2">irs-w2</option><option value="irs-1099">irs-1099</option><option value="financial-report">financial-report</option></select></label>',
    '<label class="sov-flex-1">Check Stock Template <select id="sov-printer-template" data-testid="printer-template-select" class="sov-select"><option value="top-check">top-check</option><option value="middle-check">middle-check</option><option value="bottom-check">bottom-check</option><option value="3-per-page">3-per-page</option></select></label>',
    '</div>',
    '<div class="sov-row">',
    '<label class="sov-flex-1">X Offset <input id="sov-printer-offset-x" data-testid="printer-offset-x" type="number" step="0.25" class="sov-input" value="0"/></label>',
    '<label class="sov-flex-1">Y Offset <input id="sov-printer-offset-y" data-testid="printer-offset-y" type="number" step="0.25" class="sov-input" value="0"/></label>',
    '<label>Unit <select id="sov-printer-unit" data-testid="printer-unit-select" class="sov-select"><option value="mm">mm</option><option value="pt">pt</option></select></label>',
    '</div>',
    '<button type="button" class="sov-btn sov-btn-primary" data-testid="btn-save-printer-profile" data-action="save-printer-profile">Save Printer Profile</button>',
    '<div id="sov-printer-status" data-testid="printer-status" class="sov-metric-sub" role="status"></div>',
    '</div>',
  ].join('');
}

/** Renders the Printer Profiles & Pre-Printed Form / Check-Stock Calibration card. */
export function renderPrinterCalibrationCard(session: UiWorkspaceSession): string {
  const profiles = listPrinterProfiles(session.dataDir);
  const firstProfile = profiles[0];
  const rows = profiles.map((p) => [
    { text: p.name },
    { text: p.documentType },
    { text: p.checkStockTemplate ?? 'n/a' },
    { text: `X: ${p.offsetXMm}mm (${p.offsetXPt}pt) / Y: ${p.offsetYMm}mm (${p.offsetYPt}pt)` },
    { text: 'Plain-Paper Test Page', href: `/api/printer/test-page?id=${encodeURIComponent(p.id)}&format=html` },
  ]);
  const previewHtml =
    firstProfile === undefined
      ? ''
      : `<div class="sov-mt-sm" data-testid="printer-svg-preview" style="max-width:340px;border:1px solid var(--sov-border,#334155);border-radius:6px;overflow:hidden;background:#fff;">${renderAlignmentTestSvg(firstProfile).replace(/width="[^"]+" height="[^"]+"/, 'width="100%" height="auto"')}</div>`;

  return renderCard({
    title: 'Printer Profiles & Check-Stock / IRS Form Calibration',
    actionsHtml: renderBadge(`${profiles.length} profiles`, 'ok'),
    bodyHtml: [
      '<div data-testid="printer-calibration-panel">',
      '<p class="sov-metric-sub">Calibrate X/Y print offsets in millimeters or points and print a plain-paper alignment ruler + target grid before feeding expensive check stock or IRS W-2 / 1099 forms.</p>',
      renderDataTable({
        columns: [
          { label: 'Profile' },
          { label: 'Document Type' },
          { label: 'Check Stock' },
          { label: 'Calibration Offset' },
          { label: 'Plain-Paper Test' },
        ],
        rows,
      }),
      '<hr class="sov-divider"/>',
      renderProfileEditorForm(),
      previewHtml,
      '</div>',
    ].join(''),
  });
}
