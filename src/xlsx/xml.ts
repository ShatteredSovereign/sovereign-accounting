/**
 * Minimal zero-dependency OOXML worksheet XML builder & parser.
 * Enforces FM-016 (formula neutralization on string cells), FM-026 (prototype-safe entity map),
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

/** Decodes basic XML entities using a prototype-safe ReadonlyMap (FM-026). */
export function unescapeXml(raw: string): string {
  return raw.replace(/&([a-zA-Z0-9#]+);/g, (full, ent: string) => {
    const mapped = XML_ENTITY_MAP.get(ent);
    if (mapped !== undefined) return mapped;
    if (ent.startsWith('#x')) {
      const code = Number.parseInt(ent.slice(2), 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : full;
    }
    if (ent.startsWith('#')) {
      const code = Number.parseInt(ent.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : full;
    }
    return full;
  });
}

/** Converts a 0-based column index to an Excel column label (A, B, ..., Z, AA). */
export function colLetter(index: number): string {
  let n = index + 1;
  let out = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    out = String.fromCharCode(65 + rem) + out;
    n = Math.floor((n - 1) / 26);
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

function parseCellTag(ref: string, inner: string): ParsedXlsxCell {
  const fMatch = /<f>([\s\S]*?)<\/f>/.exec(inner);
  const tMatch = /<t[^>]*>([\s\S]*?)<\/t>/.exec(inner);
  const vMatch = /<v>([\s\S]*?)<\/v>/.exec(inner);
  const rawVal = tMatch?.[1] ?? vMatch?.[1] ?? '';
  return {
    ref,
    value: unescapeXml(rawVal),
    formula: fMatch?.[1] === undefined ? null : unescapeXml(fMatch[1]),
  };
}

/** Parses an OOXML worksheet XML string back into rows of cells. */
export function parseSheetXml(xml: string): readonly (readonly ParsedXlsxCell[])[] {
  const rows: ParsedXlsxCell[][] = [];
  const rowRe = /<row\b[^>]*>([\s\S]*?)<\/row>/g;
  for (let rm = rowRe.exec(xml); rm !== null; rm = rowRe.exec(xml)) {
    const rowBody = rm[1] ?? '';
    const cells: ParsedXlsxCell[] = [];
    const cellRe = /<c\b[^>]*\br="([A-Z]+[0-9]+)"[^>]*>([\s\S]*?)<\/c>/g;
    for (let cm = cellRe.exec(rowBody); cm !== null; cm = cellRe.exec(rowBody)) {
      cells.push(parseCellTag(cm[1] ?? '', cm[2] ?? ''));
    }
    rows.push(cells);
  }
  return rows;
}
