/**
 * Pure-TS OOXML (.docx, .xlsx, .pptx) text and table extractor honoring sovereign-ooxml-text-extract.
 * Reuses hardened readZip (FM-009), computes deterministic fidelityScore (0-100) and
 * reviewFlags (merged cells, formulas, hidden sheets, comments, tracked changes), and runs
 * every extracted byte through scanUntrustedText (FM-012, FM-019).
 */
import { keepPrintableExtractedText } from '../security/binary-sanitize.ts';
import { scanUntrustedText, type SanitizeFinding } from '../security/sanitizer.ts';
import { DEFAULT_ZIP_LIMITS, readZip, type ZipReadLimits } from '../xlsx/zip.ts';
import { tryLoadSiblingModule } from './delegation.ts';
import {
  computeSuiteReviewTier,
  type SuiteExtractedTable,
  type SuiteReviewFlag,
  type SuiteReviewTier,
} from './types.ts';

/** Result of OOXML extraction with deterministic fidelity scoring and review flags. */
export interface OoxmlExtractionResult {
  readonly kind: 'docx' | 'xlsx' | 'pptx';
  readonly extractorId: string;
  readonly delegated: boolean;
  readonly rawText: string;
  readonly sanitizedText: string;
  readonly fidelityScore: number;
  readonly reviewTier: SuiteReviewTier;
  readonly reviewFlags: readonly SuiteReviewFlag[];
  readonly tables: readonly SuiteExtractedTable[];
  readonly flagged: boolean;
  readonly sanitizerFindings: readonly SanitizeFinding[];
}

const XML_ENTITY_MAP = new Map<string, string>([
  ['amp', '&'],
  ['lt', '<'],
  ['gt', '>'],
  ['quot', '"'],
  ['apos', "'"],
]);

function decodeNumericEntity(ent: string, fallback: string): string {
  const isHex = ent.startsWith('#x') || ent.startsWith('#X');
  const code = Number.parseInt(ent.slice(isHex ? 2 : 1), isHex ? 16 : 10);
  return Number.isFinite(code) ? String.fromCodePoint(code) : fallback;
}

function decodeXmlText(raw: string): string {
  return raw.replace(/&([a-z]+|#\d+|#x[0-9a-f]+);/gi, (match, ent: string) => {
    const named = XML_ENTITY_MAP.get(ent.toLowerCase());
    if (named !== undefined) return named;
    return ent.startsWith('#') ? decodeNumericEntity(ent, match) : match;
  });
}

function entryText(entries: ReadonlyMap<string, Uint8Array>, key: string): string {
  const buf = entries.get(key);
  return buf !== undefined ? new TextDecoder('utf-8', { fatal: false }).decode(buf) : '';
}

function extractTagValues(xml: string, tagPattern: RegExp): string[] {
  const out: string[] = [];
  for (const m of xml.matchAll(tagPattern)) {
    const val = decodeXmlText(m[1] ?? '').trim();
    if (val !== '') out.push(val);
  }
  return out;
}

function extractDocx(entries: ReadonlyMap<string, Uint8Array>, flags: SuiteReviewFlag[]): string {
  const xml = entryText(entries, 'word/document.xml');
  if (entries.has('word/comments.xml')) {
    flags.push({ code: 'ooxml_comments_present', severity: 'warn', location: 'word/comments.xml', message: 'DOCX contains reviewer comments' });
  }
  if (/<w:(ins|del)\b/.test(xml)) {
    flags.push({ code: 'ooxml_tracked_changes', severity: 'high', location: 'word/document.xml', message: 'DOCX contains unresolved tracked changes' });
  }
  const paragraphs: string[] = [];
  for (const p of xml.matchAll(/<w:p\b[^>]*>([\s\S]*?)<\/w:p>/g)) {
    const runs = extractTagValues(p[1] ?? '', /<w:t\b[^>]*>([\s\S]*?)<\/w:t>/g);
    if (runs.length > 0) paragraphs.push(runs.join(' '));
  }
  return paragraphs.join('\n');
}

function parseSharedStrings(entries: ReadonlyMap<string, Uint8Array>): string[] {
  const xml = entryText(entries, 'xl/sharedStrings.xml');
  if (xml === '') return [];
  const out: string[] = [];
  for (const si of xml.matchAll(/<si\b[^>]*>([\s\S]*?)<\/si>/g)) {
    const parts = extractTagValues(si[1] ?? '', /<t\b[^>]*>([\s\S]*?)<\/t>/g);
    out.push(parts.join(''));
  }
  return out;
}

function lookupSharedString(raw: string, shared: readonly string[]): string {
  const idx = Number.parseInt(raw, 10);
  return Number.isFinite(idx) ? (shared[idx] ?? '') : '';
}

function sliceBetween(src: string, open: string, close: string): string | null {
  const start = src.indexOf(open);
  if (start < 0) return null;
  const end = src.indexOf(close, start + open.length);
  return end < 0 ? null : src.slice(start + open.length, end);
}

function extractInlineCellText(cellXml: string): string | null {
  const isBody = sliceBetween(cellXml, '<is>', '</is>');
  if (isBody === null) return null;
  const tOpen = isBody.indexOf('<t');
  if (tOpen < 0) return null;
  const gt = isBody.indexOf('>', tOpen);
  const tClose = gt >= 0 ? isBody.indexOf('</t>', gt + 1) : -1;
  return tClose < 0 ? null : decodeXmlText(isBody.slice(gt + 1, tClose)).trim();
}

function parseCellValue(cellXml: string, shared: readonly string[]): string {
  const inline = extractInlineCellText(cellXml);
  if (inline !== null) return inline;
  const vRaw = sliceBetween(cellXml, '<v>', '</v>');
  if (vRaw === null) return '';
  const raw = decodeXmlText(vRaw).trim();
  return cellXml.includes('t="s"') ? lookupSharedString(raw, shared) : raw;
}

function parseWorksheetRows(xml: string, shared: readonly string[]): string[][] {
  const rows: string[][] = [];
  for (const r of xml.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)) {
    const cells: string[] = [];
    for (const c of (r[1] ?? '').matchAll(/<c\b[^>]*>([\s\S]*?)<\/c>/g)) {
      cells.push(parseCellValue(c[0], shared));
    }
    if (cells.some((val) => val !== '')) rows.push(cells);
  }
  return rows;
}

function scanXlsxFlags(
  entries: ReadonlyMap<string, Uint8Array>,
  sheetName: string,
  sheetXml: string,
  flags: SuiteReviewFlag[],
): void {
  if (/<f\b/.test(sheetXml)) {
    flags.push({ code: 'ooxml_formulas_present', severity: 'warn', location: sheetName, message: `Worksheet ${sheetName} contains formulas` });
  }
  if (/<mergeCells\b/.test(sheetXml)) {
    flags.push({ code: 'ooxml_merged_cells', severity: 'warn', location: sheetName, message: `Worksheet ${sheetName} contains merged cells` });
  }
  const hasComment = [...entries.keys()].some((k) => /^xl\/comments\d*\.xml$/.test(k));
  if (hasComment && !flags.some((f) => f.code === 'ooxml_comments_present')) {
    flags.push({ code: 'ooxml_comments_present', severity: 'warn', location: 'xl/comments', message: 'Workbook contains cell comments' });
  }
}

function extractXlsx(
  entries: ReadonlyMap<string, Uint8Array>,
  flags: SuiteReviewFlag[],
): { text: string; tables: SuiteExtractedTable[] } {
  const wbXml = entryText(entries, 'xl/workbook.xml');
  if (/state="(hidden|veryHidden)"/i.test(wbXml)) {
    flags.push({ code: 'ooxml_hidden_sheet', severity: 'high', location: 'xl/workbook.xml', message: 'Workbook contains hidden worksheet(s)' });
  }
  const shared = parseSharedStrings(entries);
  const sheetKeys = [...entries.keys()].filter((k) => /^xl\/worksheets\/sheet\d+\.xml$/.test(k)).sort();
  const tables: SuiteExtractedTable[] = [];
  const textLines: string[] = [];
  for (const key of sheetKeys) {
    const xml = entryText(entries, key);
    scanXlsxFlags(entries, key, xml, flags);
    const rows = parseWorksheetRows(xml, shared);
    tables.push({ name: key, rows });
    for (const row of rows) textLines.push(row.join('\t'));
  }
  return { text: textLines.join('\n'), tables };
}

function extractPptx(entries: ReadonlyMap<string, Uint8Array>, flags: SuiteReviewFlag[]): string {
  const slideKeys = [...entries.keys()].filter((k) => /^ppt\/slides\/slide\d+\.xml$/.test(k)).sort();
  const hasNotes = [...entries.keys()].some((k) => /^ppt\/notesSlides\/notesSlide\d+\.xml$/.test(k));
  if (hasNotes) {
    flags.push({ code: 'ooxml_speaker_notes', severity: 'info', location: 'ppt/notesSlides', message: 'Presentation includes speaker notes' });
  }
  const slides: string[] = [];
  for (const key of slideKeys) {
    const runs = extractTagValues(entryText(entries, key), /<a:t\b[^>]*>([\s\S]*?)<\/a:t>/g);
    if (runs.length > 0) slides.push(runs.join(' '));
  }
  return slides.join('\n');
}

function scoreFidelity(flags: readonly SuiteReviewFlag[]): number {
  let penalty = 0;
  for (const f of flags) {
    if (f.severity === 'high') penalty += 20;
    else if (f.severity === 'warn') penalty += 10;
    else penalty += 3;
  }
  return Math.max(0, 100 - penalty);
}

/** Extracts text and tables from a .docx, .xlsx, or .pptx archive with fidelity scoring and sanitization. */
export async function extractOoxmlWithSuite(
  bytes: Uint8Array,
  kind: 'docx' | 'xlsx' | 'pptx',
  zipLimits: ZipReadLimits = DEFAULT_ZIP_LIMITS,
): Promise<OoxmlExtractionResult> {
  const entries = readZip(bytes, zipLimits);
  const flags: SuiteReviewFlag[] = [];
  const sibling = await tryLoadSiblingModule('sovereign-ooxml-text-extract');
  const delegated = sibling !== null && typeof sibling['extractOoxmlText'] === 'function';
  let rawText: string;
  let tables: SuiteExtractedTable[] = [];
  if (delegated) {
    const fn = sibling['extractOoxmlText'] as (buf: Uint8Array) => Promise<string>;
    rawText = await fn(bytes);
  } else if (kind === 'docx') {
    rawText = extractDocx(entries, flags);
  } else if (kind === 'xlsx') {
    const res = extractXlsx(entries, flags);
    rawText = res.text;
    tables = res.tables;
  } else {
    rawText = extractPptx(entries, flags);
  }

  const scanned = scanUntrustedText(keepPrintableExtractedText(rawText));
  const fidelityScore = scoreFidelity(flags);
  return {
    kind,
    extractorId: delegated ? 'sovereign-ooxml-text-extract' : 'built-in-ooxml-extract',
    delegated,
    rawText,
    sanitizedText: scanned.cleanText,
    fidelityScore,
    reviewTier: computeSuiteReviewTier(fidelityScore, flags),
    reviewFlags: flags,
    tables,
    flagged: scanned.flagged,
    sanitizerFindings: scanned.findings,
  };
}
