/**
 * Public exports for Sovereign Accounting's Printer Profiles & Check-Stock / IRS Form Calibration module.
 */
export {
  LETTER_HEIGHT_MM,
  LETTER_WIDTH_MM,
  MAX_OFFSET_MM,
  MAX_OFFSET_PT,
  PT_PER_MM,
  VALID_CHECK_TEMPLATES,
  VALID_DOCUMENT_TYPES,
  VALID_OFFSET_UNITS,
  VALID_PAPER_SIZES,
  getCheckTemplateBoxes,
  getTargetBoxesForProfile,
  mmToPt,
  ptToMm,
  type AlignmentTargetBox,
  type CheckStockTemplateId,
  type OffsetUnit,
  type PaperSizeId,
  type PrintDocumentType,
  type PrinterProfile,
  type SavePrinterProfileInput,
} from './types.ts';
export {
  deletePrinterProfile,
  getPrinterProfile,
  listPrinterProfiles,
  savePrinterProfile,
} from './store.ts';
export {
  renderAlignmentTestHtml,
  renderAlignmentTestSvg,
} from './test-page.ts';
