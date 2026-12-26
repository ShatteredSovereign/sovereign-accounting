/**
 * Plain-paper alignment test page generator (exact-scale SVG & printable HTML)
 * for verifying check-stock (Payee/Date/Amount/MICR) and IRS W-2/1099 form coordinates
 * before feeding expensive pre-printed stock.
 */
import { escapeHtml } from '../ui/design-system/escape.ts';
import {
  LETTER_HEIGHT_MM,
  LETTER_WIDTH_MM,
  getTargetBoxesForProfile,
  type AlignmentTargetBox,
  type PrinterProfile,
} from './types.ts';

const RULER_STEP_MM = 10;
const RULER_LABEL_STEP_MM = 20;
const RULER_MAJOR_STEP_MM = 50;
const RULER_MAX_X_MM = 200;
const RULER_MAX_Y_MM = 270;
const RULER_MAJOR_TICK_MM = 5;
const RULER_MINOR_TICK_MM = 3;
const RULER_LABEL_OFFSET_MM = 0.8;
const CROSSHAIR_HALF_MM = 5;
const CORNER_INSET_MM = 12;
const HALF_DIVISOR = 2;
const COORD_SCALE = 100;
const LABEL_X_PAD_MM = 1.5;
const LABEL_Y_PAD_MM = 4.2;
const FOOTER_BOTTOM_PAD_MM = 4;

function renderHorizontalTicks(): string {
  const parts: string[] = [];
  for (let x = RULER_STEP_MM; x <= RULER_MAX_X_MM; x += RULER_STEP_MM) {
    const h = x % RULER_MAJOR_STEP_MM === 0 ? RULER_MAJOR_TICK_MM : RULER_MINOR_TICK_MM;
    parts.push(`<line x1="${x}" y1="0" x2="${x}" y2="${h}" stroke="#475569" stroke-width="0.3"/>`);
    if (x % RULER_LABEL_STEP_MM === 0) {
      parts.push(`<text x="${x + RULER_LABEL_OFFSET_MM}" y="4.5" font-size="2.3" fill="#475569" font-family="monospace">${x}mm</text>`);
    }
  }
  return parts.join('');
}

function renderVerticalTicks(): string {
  const parts: string[] = [];
  for (let y = RULER_STEP_MM; y <= RULER_MAX_Y_MM; y += RULER_STEP_MM) {
    const w = y % RULER_MAJOR_STEP_MM === 0 ? RULER_MAJOR_TICK_MM : RULER_MINOR_TICK_MM;
    parts.push(`<line x1="0" y1="${y}" x2="${w}" y2="${y}" stroke="#475569" stroke-width="0.3"/>`);
    if (y % RULER_LABEL_STEP_MM === 0) {
      parts.push(`<text x="1" y="${y - RULER_LABEL_OFFSET_MM}" font-size="2.3" fill="#475569" font-family="monospace">${y}</text>`);
    }
  }
  return parts.join('');
}

function renderRulerTicks(): string {
  return renderHorizontalTicks() + renderVerticalTicks();
}

function renderCrosshair(cx: number, cy: number): string {
  return [
    `<line x1="${cx - CROSSHAIR_HALF_MM}" y1="${cy}" x2="${cx + CROSSHAIR_HALF_MM}" y2="${cy}" stroke="#0f172a" stroke-width="0.35"/>`,
    `<line x1="${cx}" y1="${cy - CROSSHAIR_HALF_MM}" x2="${cx}" y2="${cy + CROSSHAIR_HALF_MM}" stroke="#0f172a" stroke-width="0.35"/>`,
    `<circle cx="${cx}" cy="${cy}" r="2.2" fill="none" stroke="#0f172a" stroke-width="0.3"/>`,
  ].join('');
}

function strokeForBox(box: AlignmentTargetBox): { readonly stroke: string; readonly dash: string; readonly fill: string } {
  if (box.accent === 'micr') return { stroke: '#b45309', dash: '2,1', fill: '#fef3c7' };
  if (box.accent === 'primary') return { stroke: '#1d4ed8', dash: '', fill: '#eff6ff' };
  return { stroke: '#64748b', dash: '1.5,1.5', fill: 'none' };
}

function renderBoxSvg(box: AlignmentTargetBox, offsetXMm: number, offsetYMm: number): string {
  const x = Math.round((box.xMm + offsetXMm) * COORD_SCALE) / COORD_SCALE;
  const y = Math.round((box.yMm + offsetYMm) * COORD_SCALE) / COORD_SCALE;
  const style = strokeForBox(box);
  const dashAttr = style.dash.length > 0 ? ` stroke-dasharray="${style.dash}"` : '';
  return [
    `<rect x="${x}" y="${y}" width="${box.widthMm}" height="${box.heightMm}" fill="${style.fill}" fill-opacity="0.45" stroke="${style.stroke}" stroke-width="0.45"${dashAttr}/>`,
    `<text x="${x + LABEL_X_PAD_MM}" y="${y + LABEL_Y_PAD_MM}" font-size="2.8" fill="#0f172a" font-family="sans-serif">${escapeHtml(box.label)}</text>`,
  ].join('');
}

/** Generates an exact-scale US Letter SVG calibration test page for a printer profile. */
export function renderAlignmentTestSvg(profile: PrinterProfile): string {
  const boxes = getTargetBoxesForProfile(profile);
  const boxSvg = boxes.map((b) => renderBoxSvg(b, profile.offsetXMm, profile.offsetYMm)).join('');
  const templateLabel = profile.checkStockTemplate ?? 'standard';
  const summary = `Profile: ${profile.name} | Type: ${profile.documentType} (${templateLabel}) | Offset: X=${profile.offsetXMm}mm (${profile.offsetXPt}pt), Y=${profile.offsetYMm}mm (${profile.offsetYPt}pt)`;

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${LETTER_WIDTH_MM}mm" height="${LETTER_HEIGHT_MM}mm" viewBox="0 0 ${LETTER_WIDTH_MM} ${LETTER_HEIGHT_MM}" role="img" aria-label="Plain-paper alignment test page">`,
    `<rect x="0" y="0" width="${LETTER_WIDTH_MM}" height="${LETTER_HEIGHT_MM}" fill="#ffffff" stroke="#cbd5e1" stroke-width="0.4"/>`,
    renderRulerTicks(),
    renderCrosshair(CORNER_INSET_MM, CORNER_INSET_MM),
    renderCrosshair(LETTER_WIDTH_MM - CORNER_INSET_MM, CORNER_INSET_MM),
    renderCrosshair(LETTER_WIDTH_MM / HALF_DIVISOR, LETTER_HEIGHT_MM / HALF_DIVISOR),
    renderCrosshair(CORNER_INSET_MM, LETTER_HEIGHT_MM - CORNER_INSET_MM),
    renderCrosshair(LETTER_WIDTH_MM - CORNER_INSET_MM, LETTER_HEIGHT_MM - CORNER_INSET_MM),
    boxSvg,
    `<text x="12" y="${LETTER_HEIGHT_MM - FOOTER_BOTTOM_PAD_MM}" font-size="2.6" fill="#334155" font-family="monospace">${escapeHtml(summary)}</text>`,
    '</svg>',
  ].join('');
}

/** Generates a self-contained printable HTML plain-paper alignment test page (100% scale, 0 margin). */
export function renderAlignmentTestHtml(profile: PrinterProfile): string {
  const svg = renderAlignmentTestSvg(profile);
  return [
    '<!doctype html><html lang="en"><head><meta charset="utf-8"/>',
    `<title>Alignment Test Page — ${escapeHtml(profile.name)}</title>`,
    '<style>',
    '@page { size: letter; margin: 0; }',
    'html, body { margin: 0; padding: 0; background: #f8fafc; font-family: system-ui, sans-serif; color: #0f172a; }',
    '.toolbar { padding: 10px 16px; background: #0f172a; color: #f8fafc; display: flex; justify-content: space-between; align-items: center; font-size: 13px; }',
    '.sheet { width: 215.9mm; height: 279.4mm; margin: 12px auto; box-shadow: 0 4px 18px rgba(0,0,0,0.18); background: #fff; }',
    '@media print { .toolbar { display: none; } .sheet { margin: 0; box-shadow: none; } }',
    '</style></head><body>',
    `<div class="toolbar"><span><strong>Plain-Paper Alignment Test:</strong> ${escapeHtml(profile.name)} (Print at 100% / Actual Size, hold over blank check or IRS form against light)</span><span>X: ${profile.offsetXMm}mm (${profile.offsetXPt}pt) | Y: ${profile.offsetYMm}mm (${profile.offsetYPt}pt)</span></div>`,
    `<div class="sheet">${svg}</div>`,
    '</body></html>',
  ].join('');
}
