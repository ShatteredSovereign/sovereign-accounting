/**
 * Public API of the P3 zero-dependency OOXML .xlsx export/import edit round-trip module (ADR 0008).
 */
export { DEFAULT_ZIP_LIMITS, crc32, readZip, writeZip, type ZipEntry, type ZipReadLimits } from './zip.ts';
export { buildSheetXml, colLetter, escapeXml, parseSheetXml, unescapeXml, type ParsedXlsxCell, type XlsxCell } from './xml.ts';
export {
  XLSX_META_SCHEMA_VERSION,
  computeWorkspaceFingerprint,
  exportBooksXlsx,
  hashEntryRow,
  readXlsxSheets,
  type ParsedWorkbookSheets,
  type XlsxRowBaseline,
  type XlsxWorkbookMeta,
} from './workbook.ts';
export {
  diffXlsxEdits,
  importXlsxEdits,
  type XlsxDiffReport,
  type XlsxRefusedEdit,
  type XlsxRowChange,
} from './roundtrip.ts';
