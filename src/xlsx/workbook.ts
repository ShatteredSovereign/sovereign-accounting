/**
 * Zero-dependency OOXML .xlsx workbook exporter and reader with hidden _sa_meta integrity sheet
 * (ADR 0008, FM-009, FM-016, FM-023, FM-029).
 */
import type { Books, Proposal } from '../core/books.ts';
import { fail } from '../core/errors.ts';
import { sha256, toHex } from '../core/hash.ts';
import { formatCentsDecimal, neutralizeFormulaCell } from '../export/sanitize.ts';
import { buildSheetXml, parseSheetXml, type ParsedXlsxCell, type XlsxCell } from './xml.ts';
import { DEFAULT_ZIP_LIMITS, readZip, writeZip, type ZipReadLimits } from './zip.ts';

/** Versioned schema identifier stored in the hidden _sa_meta sheet. */
export const XLSX_META_SCHEMA_VERSION = 'sovereign.xlsx-meta.v1' as const;

const CONTENT_TYPES_XML = [
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
  '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">',
  '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>',
  '<Default Extension="xml" ContentType="application/xml"/>',
  '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>',
  '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>',
  '<Override PartName="/xl/worksheets/sheet2.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>',
  '<Override PartName="/xl/worksheets/sheet3.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>',
  '</Types>',
].join('');

const ROOT_RELS_XML = [
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
  '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">',
  '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>',
  '</Relationships>',
].join('');

const WORKBOOK_XML = [
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
  '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">',
  '<sheets>',
  '<sheet name="Trial_Balance" sheetId="1" r:id="rId1"/>',
  '<sheet name="Entries" sheetId="2" r:id="rId2"/>',
  '<sheet name="_sa_meta" sheetId="3" state="hidden" r:id="rId3"/>',
  '</sheets>',
  '</workbook>',
].join('');

const WORKBOOK_RELS_XML = [
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
  '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">',
  '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>',
  '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/>',
  '<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet3.xml"/>',
  '</Relationships>',
].join('');

/** Baseline metadata for one exported journal line stored in _sa_meta. */
export interface XlsxRowBaseline {
  readonly rowKey: string;
  readonly proposalId: number;
  readonly lineIndex: number;
  readonly editable: boolean;
  readonly account: string;
  readonly amountDecimal: string;
  readonly memo: string;
  readonly rowSha256: string;
}

/** Integrity metadata embedded in the hidden _sa_meta worksheet. */
export interface XlsxWorkbookMeta {
  readonly schemaVersion: typeof XLSX_META_SCHEMA_VERSION;
  readonly workspaceFingerprint: string;
  readonly booksName: string;
  readonly headHash: string;
  readonly exportedAt: string;
  readonly tbTotalDebitFormula: string;
  readonly tbTotalCreditFormula: string;
  readonly tbTotalDebitValue: string;
  readonly tbTotalCreditValue: string;
  readonly rows: readonly XlsxRowBaseline[];
}

/** Parsed sheets returned by readXlsxSheets. */
export interface ParsedWorkbookSheets {
  readonly trialBalance: readonly (readonly ParsedXlsxCell[])[];
  readonly entries: readonly (readonly ParsedXlsxCell[])[];
  readonly meta: XlsxWorkbookMeta;
}

/** Computes a deterministic workspace fingerprint bound to books name and head hash. */
export function computeWorkspaceFingerprint(books: Books): string {
  const s = books.status();
  return toHex(sha256(`${s.name}:${s.head.hash}`));
}

/** Computes a deterministic SHA-256 hash of an editable journal row's key fields. */
export function hashEntryRow(account: string, amountDecimal: string, memo: string): string {
  return toHex(sha256(`${account}|\u001f|${amountDecimal}|\u001f|${memo}`));
}

function strCell(value: string): XlsxCell {
  return { kind: 'string', value };
}

function numFromCents(cents: bigint): number {
  return Number(formatCentsDecimal(cents));
}

function buildTrialBalanceSheet(books: Books, asOf?: string): {
  readonly xml: string;
  readonly totalDebitFormula: string;
  readonly totalCreditFormula: string;
  readonly totalDebitValue: string;
  readonly totalCreditValue: string;
} {
  const tb = books.trialBalance(asOf === undefined ? {} : { asOf });
  const rows: (readonly XlsxCell[])[] = [
    [strCell('Account'), strCell('Name'), strCell('Class'), strCell('Debit'), strCell('Credit'), strCell('Balance')],
  ];
  for (const r of tb.rows) {
    rows.push([
      strCell(r.account),
      strCell(r.name),
      strCell(r.class),
      { kind: 'number', value: numFromCents(r.debitCents) },
      { kind: 'number', value: numFromCents(r.creditCents) },
      { kind: 'number', value: numFromCents(r.balanceCents) },
    ]);
  }
  const lastDataRow = Math.max(2, rows.length);
  const totalDebitFormula = `SUM(D2:D${String(lastDataRow)})`;
  const totalCreditFormula = `SUM(E2:E${String(lastDataRow)})`;
  rows.push([
    strCell('TOTAL'),
    strCell(''),
    strCell(''),
    { kind: 'formula', formula: totalDebitFormula, value: numFromCents(tb.totalDebitCents) },
    { kind: 'formula', formula: totalCreditFormula, value: numFromCents(tb.totalCreditCents) },
    { kind: 'number', value: 0 },
  ]);
  return {
    xml: buildSheetXml(rows),
    totalDebitFormula,
    totalCreditFormula,
    totalDebitValue: String(numFromCents(tb.totalDebitCents)),
    totalCreditValue: String(numFromCents(tb.totalCreditCents)),
  };
}

function appendProposalRows(
  p: Proposal,
  rows: (readonly XlsxCell[])[],
  baselines: XlsxRowBaseline[],
): void {
  const editable = p.postedAs === null;
  const entryRef = p.postedAs === null ? `P-${String(p.id)}` : `E-${String(p.postedAs)}`;
  p.entry.lines.forEach((line, idx) => {
    const rowKey = `${String(p.id)}:${String(idx)}`;
    const amtDec = formatCentsDecimal(BigInt(line.amountCents));
    const memo = line.memo ?? p.entry.memo;
    rows.push([
      strCell(rowKey),
      strCell(entryRef),
      strCell(p.entry.date),
      strCell(p.entry.kind),
      strCell(line.account),
      { kind: 'number', value: numFromCents(BigInt(line.amountCents)) },
      strCell(memo),
    ]);
    const safeAccount = neutralizeFormulaCell(line.account);
    const safeMemo = neutralizeFormulaCell(memo);
    baselines.push({
      rowKey,
      proposalId: p.id,
      lineIndex: idx,
      editable,
      account: line.account,
      amountDecimal: amtDec,
      memo,
      rowSha256: hashEntryRow(safeAccount, amtDec, safeMemo),
    });
  });
}

function buildEntriesSheet(books: Books): { readonly xml: string; readonly baselines: readonly XlsxRowBaseline[] } {
  const rows: (readonly XlsxCell[])[] = [
    [strCell('Row_Key'), strCell('Ref'), strCell('Date'), strCell('Kind'), strCell('Account'), strCell('Amount'), strCell('Memo')],
  ];
  const baselines: XlsxRowBaseline[] = [];
  for (const p of books.proposals('all')) appendProposalRows(p, rows, baselines);
  return { xml: buildSheetXml(rows), baselines };
}

/** Exports an open Books instance to a zero-dep OOXML .xlsx buffer with hidden _sa_meta sheet. */
export function exportBooksXlsx(
  books: Books,
  options: { readonly asOf?: string; readonly exportedAt?: string } = {},
): Uint8Array {
  const status = books.status();
  const tbSheet = buildTrialBalanceSheet(books, options.asOf);
  const entriesSheet = buildEntriesSheet(books);
  const meta: XlsxWorkbookMeta = {
    schemaVersion: XLSX_META_SCHEMA_VERSION,
    workspaceFingerprint: computeWorkspaceFingerprint(books),
    booksName: status.name,
    headHash: status.head.hash,
    exportedAt: options.exportedAt ?? new Date().toISOString(),
    tbTotalDebitFormula: tbSheet.totalDebitFormula,
    tbTotalCreditFormula: tbSheet.totalCreditFormula,
    tbTotalDebitValue: tbSheet.totalDebitValue,
    tbTotalCreditValue: tbSheet.totalCreditValue,
    rows: entriesSheet.baselines,
  };
  const metaXml = buildSheetXml([
    [strCell('key'), strCell('value')],
    [strCell('meta_json'), strCell(JSON.stringify(meta))],
  ]);
  const enc = (s: string): Uint8Array => new TextEncoder().encode(s);
  return writeZip([
    { name: '[Content_Types].xml', data: enc(CONTENT_TYPES_XML) },
    { name: '_rels/.rels', data: enc(ROOT_RELS_XML) },
    { name: 'xl/workbook.xml', data: enc(WORKBOOK_XML) },
    { name: 'xl/_rels/workbook.xml.rels', data: enc(WORKBOOK_RELS_XML) },
    { name: 'xl/worksheets/sheet1.xml', data: enc(tbSheet.xml) },
    { name: 'xl/worksheets/sheet2.xml', data: enc(entriesSheet.xml) },
    { name: 'xl/worksheets/sheet3.xml', data: enc(metaXml) },
  ]);
}

function isWorkbookMeta(value: unknown): value is XlsxWorkbookMeta {
  if (typeof value !== 'object' || value === null) return false;
  const rec = value as Record<string, unknown>;
  return (
    rec['schemaVersion'] === XLSX_META_SCHEMA_VERSION &&
    typeof rec['workspaceFingerprint'] === 'string' &&
    Array.isArray(rec['rows'])
  );
}

/** Reads and parses the Trial_Balance, Entries, and hidden _sa_meta sheets from an .xlsx buffer. */
export function readXlsxSheets(
  xlsxBytes: Uint8Array,
  limits: ZipReadLimits = DEFAULT_ZIP_LIMITS,
): ParsedWorkbookSheets {
  const files = readZip(xlsxBytes, limits);
  const dec = (path: string): string => {
    const raw = files.get(path);
    if (raw === undefined) fail('INVALID_INPUT', `workbook missing required OOXML part: ${path}`);
    return new TextDecoder('utf-8', { fatal: true }).decode(raw);
  };
  const trialBalance = parseSheetXml(dec('xl/worksheets/sheet1.xml'));
  const entries = parseSheetXml(dec('xl/worksheets/sheet2.xml'));
  const metaRows = parseSheetXml(dec('xl/worksheets/sheet3.xml'));
  const rawMetaJson = metaRows[1]?.[1]?.value;
  if (rawMetaJson === undefined) fail('INVALID_INPUT', 'workbook is missing hidden _sa_meta integrity payload');
  const parsed: unknown = JSON.parse(rawMetaJson);
  if (!isWorkbookMeta(parsed)) {
    fail('INVALID_INPUT', 'unsupported or malformed _sa_meta payload');
  }
  const meta = parsed;
  return { trialBalance, entries, meta };
}
