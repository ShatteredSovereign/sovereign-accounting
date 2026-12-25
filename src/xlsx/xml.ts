/**
 * Minimal zero-dependency OOXML worksheet XML builder & parser.
 * Enforces FM-013 (linear O(n) tag scanning, no polynomial regexes),
 * FM-016 (formula neutralization on string cells), FM-026 (prototype-safe entity map),
 * and FM-029 (finite numeric cell guards).
 */
import { fail } from '../core/errors.ts';
import { neutralizeFormulaCell } from '../export/sanitize.ts';

/** One typed cell in an OOXML worksheet. */
export type XlsxCell =
  | { readonly kind: 'string'; readonly value: string }
  | { readonly kind: 'number'; readonly value: number }
  | { readonly kind: 'formula'; readonly formula: string; readonly value: number };

/** One parsed cell read back from an OOXML worksheet. */
export interface ParsedXlsxCell {
  readonly ref: string;
  readonly value: string;
  readonly formula: string | null;
}

const ASCII_UPPER_A = 65;
const ALPHABET_SIZE = 26;
const HEX_RADIX = 16;
const DEC_RADIX = 10;

const XML_ESCAPE_MAP: ReadonlyMap<string, string> = new Map([
  ['&', '&amp;'],
  ['<', '&lt;'],
  ['>', '&gt;'],
  ['"', '&quot;'],
  ["'", '&apos;'],
]);

const XML_ENTITY_MAP: ReadonlyMap<string, string> = new Map([
  ['amp', '&'],
  ['lt', '<'],
  ['gt', '>'],
  ['quot', '"'],
  ['apos', "'"],
]);

/** Escapes XML special characters. */
export function escapeXml(raw: string): string {
  let out = '';
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i] ?? '';
    out += XML_ESCAPE_MAP.get(ch) ?? ch;
  }
  return out;
}

function decodeNumericEntity(ent: string, full: string): string {
  const isHex = ent.startsWith('#x');
  const digits = isHex ? ent.slice(2) : ent.slice(1);
  const code = Number.parseInt(digits, isHex ? HEX_RADIX : DEC_RADIX);
  return Number.isFinite(code) ? String.fromCodePoint(code) : full;
}

/** Decodes basic XML entities using a prototype-safe ReadonlyMap (FM-026). */
export function unescapeXml(raw: string): string {
  return raw.replace(/&([a-zA-Z0-9#]+);/g, (full, ent: string) => {
    const mapped = XML_ENTITY_MAP.get(ent);
    if (mapped !== undefined) return mapped;
    return ent.startsWith('#') ? decodeNumericEntity(ent, full) : full;
  });
}

/** Converts a 0-based column index to an Excel column label (A, B, ..., Z, AA). */
export function colLetter(index: number): string {
  let n = index + 1;
  let out = '';
  while (n > 0) {
    const rem = (n - 1) % ALPHABET_SIZE;
    out = String.fromCharCode(ASCII_UPPER_A + rem) + out;
    n = Math.floor((n - 1) / ALPHABET_SIZE);
  }
  return out;
}

function renderCellXml(ref: string, cell: XlsxCell): string {
  if (cell.kind === 'string') {
    const safe = neutralizeFormulaCell(cell.value);
    return `<c r="${ref}" t="inlineStr"><is><t>${escapeXml(safe)}</t></is></c>`;
  }
  if (!Number.isFinite(cell.value)) {
    fail('INVALID_INPUT', `non-finite numeric cell value at ${ref} (FM-029)`);
  }
  if (cell.kind === 'number') {
    return `<c r="${ref}" t="n"><v>${String(cell.value)}</v></c>`;
  }
  return `<c r="${ref}"><f>${escapeXml(cell.formula)}</f><v>${String(cell.value)}</v></c>`;
}

/** Builds a valid OOXML worksheet XML string from typed rows. */
export function buildSheetXml(rows: readonly (readonly XlsxCell[])[]): string {
  const rowXml = rows
    .map((cells, rIdx) => {
      const rowNo = rIdx + 1;
      const rendered = cells.map((c, cIdx) => renderCellXml(`${colLetter(cIdx)}${String(rowNo)}`, c)).join('');
      return `<row r="${String(rowNo)}">${rendered}</row>`;
    })
    .join('');
  return [
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
    '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">',
    `<sheetData>${rowXml}</sheetData>`,
    '</worksheet>',
  ].join('');
}

function extractSimpleTag(xml: string, tagName: string): string | null {
  const openPrefix = `<${tagName}`;
  const openStart = xml.indexOf(openPrefix);
  if (openStart < 0) return null;
  const gt = xml.indexOf('>', openStart + openPrefix.length);
  if (gt < 0) return null;
  const closeTag = `</${tagName}>`;
  const closeIdx = xml.indexOf(closeTag, gt + 1);
  if (closeIdx < 0) return null;
  return xml.slice(gt + 1, closeIdx);
}

function extractRefAttr(openTagAttrs: string): string {
  const marker = 'r="';
  const start = openTagAttrs.indexOf(marker);
  if (start < 0) return '';
  const valStart = start + marker.length;
  const end = openTagAttrs.indexOf('"', valStart);
  return end < 0 ? '' : openTagAttrs.slice(valStart, end);
}

function parseCellTag(ref: string, inner: string): ParsedXlsxCell {
  const fText = extractSimpleTag(inner, 'f');
  const tText = extractSimpleTag(inner, 't');
  const vText = extractSimpleTag(inner, 'v');
  const rawVal = tText ?? vText ?? '';
  return {
    ref,
    value: unescapeXml(rawVal),
    formula: fText === null ? null : unescapeXml(fText),
  };
}

function parseCellsInRow(rowBody: string): ParsedXlsxCell[] {
  const cells: ParsedXlsxCell[] = [];
  let cursor = 0;
  while (cursor < rowBody.length) {
    const start = rowBody.indexOf('<c ', cursor);
    if (start < 0) break;
    const gt = rowBody.indexOf('>', start + 3);
    if (gt < 0) break;
    const end = rowBody.indexOf('</c>', gt + 1);
    if (end < 0) break;
    const ref = extractRefAttr(rowBody.slice(start, gt));
    cells.push(parseCellTag(ref, rowBody.slice(gt + 1, end)));
    cursor = end + 4;
  }
  return cells;
}

/** Parses an OOXML worksheet XML string back into rows of cells in linear O(n) time. */
export function parseSheetXml(xml: string): readonly (readonly ParsedXlsxCell[])[] {
  const rows: ParsedXlsxCell[][] = [];
  let cursor = 0;
  while (cursor < xml.length) {
    const start = xml.indexOf('<row', cursor);
    if (start < 0) break;
    const gt = xml.indexOf('>', start + 4);
    if (gt < 0) break;
    const end = xml.indexOf('</row>', gt + 1);
    if (end < 0) break;
    rows.push(parseCellsInRow(xml.slice(gt + 1, end)));
    cursor = end + 6;
  }
  return rows;
}
