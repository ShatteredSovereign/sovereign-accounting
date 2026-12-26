/**
 * Types, unit conversions (mm <-> pt), and standard US Letter form/check-stock geometry
 * for Sovereign Accounting's local-first Printer Profiles & Calibration module.
 */

/** Supported printable document categories. */
export type PrintDocumentType = 'payroll-check' | 'irs-w2' | 'irs-1099' | 'financial-report';

/** Supported pre-printed laser check-stock layouts (US Letter 8.5 x 11 in). */
export type CheckStockTemplateId = 'top-check' | 'middle-check' | 'bottom-check' | '3-per-page';

/** Calibration offset unit. */
export type OffsetUnit = 'mm' | 'pt';

/** Supported paper sizes (mm). */
export type PaperSizeId = 'letter' | 'legal';

/** Points per millimeter (72 pt / 25.4 mm). */
export const PT_PER_MM = 72 / 25.4;

/** Maximum absolute X or Y calibration offset in millimeters (preventing overflow/unprintable shifts). */
export const MAX_OFFSET_MM = 50;

/** Maximum absolute X or Y calibration offset in points. */
export const MAX_OFFSET_PT = Math.round(MAX_OFFSET_MM * PT_PER_MM * 100) / 100;

/** US Letter dimensions in millimeters (8.5 x 11 inches). */
export const LETTER_WIDTH_MM = 215.9;
export const LETTER_HEIGHT_MM = 279.4;

/** Saved printer profile with synchronized mm and pt offsets. */
export interface PrinterProfile {
  readonly id: string;
  readonly name: string;
  readonly documentType: PrintDocumentType;
  readonly checkStockTemplate: CheckStockTemplateId | null;
  readonly offsetXMm: number;
  readonly offsetYMm: number;
  readonly offsetXPt: number;
  readonly offsetYPt: number;
  readonly paperSize: PaperSizeId;
  readonly updatedAt: string;
}

/** Input for creating or updating a printer calibration profile. */
export interface SavePrinterProfileInput {
  readonly id?: string;
  readonly name: string;
  readonly documentType: PrintDocumentType;
  readonly checkStockTemplate?: CheckStockTemplateId | null;
  readonly offsetX: number;
  readonly offsetY: number;
  readonly unit?: OffsetUnit;
  readonly paperSize?: PaperSizeId;
}

/** One labeled rectangular alignment target box in millimeters from page top-left. */
export interface AlignmentTargetBox {
  readonly label: string;
  readonly xMm: number;
  readonly yMm: number;
  readonly widthMm: number;
  readonly heightMm: number;
  readonly accent?: 'primary' | 'micr' | 'muted';
}

export const VALID_DOCUMENT_TYPES: ReadonlySet<string> = new Set<PrintDocumentType>([
  'payroll-check', 'irs-w2', 'irs-1099', 'financial-report',
]);

export const VALID_CHECK_TEMPLATES: ReadonlySet<string> = new Set<CheckStockTemplateId>([
  'top-check', 'middle-check', 'bottom-check', '3-per-page',
]);

export const VALID_OFFSET_UNITS: ReadonlySet<string> = new Set<OffsetUnit>(['mm', 'pt']);
export const VALID_PAPER_SIZES: ReadonlySet<string> = new Set<PaperSizeId>(['letter', 'legal']);

const ROUND_SCALE = 100;
const MIDDLE_CHECK_Y_MM = 95.25;
const BOTTOM_CHECK_Y_MM = 190.5;
const THREE_UP_CHECK2_Y_MM = 88.9;
const THREE_UP_CHECK3_Y_MM = 177.8;
const W2_TOP_Y_MM = 10;
const W2_BOTTOM_Y_MM = 144;
const FORM_1099_TOP_Y_MM = 12;
const FORM_1099_BOTTOM_Y_MM = 146;

/** Converts millimeters to PostScript points rounded to 2 decimal places. */
export function mmToPt(mm: number): number {
  return Math.round(mm * PT_PER_MM * ROUND_SCALE) / ROUND_SCALE;
}

/** Converts PostScript points to millimeters rounded to 2 decimal places. */
export function ptToMm(pt: number): number {
  return Math.round((pt / PT_PER_MM) * ROUND_SCALE) / ROUND_SCALE;
}

function parseSpecRow(row: string, originY: number, prefix: string): AlignmentTargetBox {
  const [label, xRaw, dyRaw, wRaw, hRaw, accent] = row.split('|') as [
    string, string, string, string, string, 'primary' | 'micr' | 'muted',
  ];
  return {
    label: `${prefix}${label}`,
    xMm: Number(xRaw),
    yMm: originY + Number(dyRaw),
    widthMm: Number(wRaw),
    heightMm: Number(hRaw),
    accent,
  };
}

function materializeBoxes(originY: number, prefix: string, specs: readonly string[]): AlignmentTargetBox[] {
  return specs.map((row) => parseSpecRow(row, originY, prefix));
}

const CHECK_SPECS: readonly string[] = [
  'Check Panel (8.5" x 3.5")|6|0|203.9|88.9|muted',
  'Date|162|14|36|8|primary',
  'Payee|26|29|128|9|primary',
  'Amount ($)|162|29|36|9|primary',
  'Amount in Words|18|41|176|8|muted',
  'Memo|18|62|78|8|muted',
  'MICR Routing / Account Line|14|75|186|8|micr',
];

const W2_SPECS: readonly string[] = [
  'Frame|12|0|191.9|127|muted',
  'Box a: Employee SSN|52|8|54|9|primary',
  'Box b: Employer EIN|16|20|90|9|primary',
  'Box 1: Wages, tips|112|20|42|10|primary',
  'Box 2: Fed tax withheld|158|20|42|10|primary',
  'Box 3: SS wages|112|34|42|10|muted',
  'Box 4: SS tax withheld|158|34|42|10|muted',
  'Box 5: Medicare wages|112|48|42|10|muted',
  'Box 6: Medicare tax|158|48|42|10|muted',
  'Employee Name & Address|16|70|92|30|primary',
];

const FORM_1099_SPECS: readonly string[] = [
  'Frame|12|0|191.9|124|muted',
  'Payer Name & Address|16|10|88|26|muted',
  'Payer TIN|16|40|42|10|primary',
  'Recipient TIN|62|40|42|10|primary',
  'Box 1: Nonemployee Comp|112|24|44|12|primary',
  'Box 4: Fed Tax Withheld|160|24|40|12|primary',
  'Recipient Name & Address|16|56|88|30|primary',
];

const REPORT_SPECS: readonly string[] = [
  'Report Safe Margin (0.5" all sides)|12.7|12.7|190.5|254|muted',
  'Report Header Band|16|16|183.9|18|primary',
  'Report Footer / Page Number Band|16|248|183.9|14|primary',
];

/** Returns standard alignment target boxes (in mm) for any check-stock template. */
export function getCheckTemplateBoxes(template: CheckStockTemplateId): AlignmentTargetBox[] {
  if (template === 'top-check') return materializeBoxes(0, 'Top: ', CHECK_SPECS);
  if (template === 'middle-check') return materializeBoxes(MIDDLE_CHECK_Y_MM, 'Middle: ', CHECK_SPECS);
  if (template === 'bottom-check') return materializeBoxes(BOTTOM_CHECK_Y_MM, 'Bottom: ', CHECK_SPECS);
  return [
    ...materializeBoxes(0, 'Check #1 ', CHECK_SPECS),
    ...materializeBoxes(THREE_UP_CHECK2_Y_MM, 'Check #2 ', CHECK_SPECS),
    ...materializeBoxes(THREE_UP_CHECK3_Y_MM, 'Check #3 ', CHECK_SPECS),
  ];
}

/** Returns alignment target boxes (in mm) for a given printer profile. */
export function getTargetBoxesForProfile(profile: PrinterProfile): AlignmentTargetBox[] {
  if (profile.documentType === 'payroll-check') return getCheckTemplateBoxes(profile.checkStockTemplate ?? 'top-check');
  if (profile.documentType === 'irs-w2') {
    return [...materializeBoxes(W2_TOP_Y_MM, 'W-2 Copy B ', W2_SPECS), ...materializeBoxes(W2_BOTTOM_Y_MM, 'W-2 Copy C ', W2_SPECS)];
  }
  if (profile.documentType === 'irs-1099') {
    return [...materializeBoxes(FORM_1099_TOP_Y_MM, '1099 Copy #1 ', FORM_1099_SPECS), ...materializeBoxes(FORM_1099_BOTTOM_Y_MM, '1099 Copy #2 ', FORM_1099_SPECS)];
  }
  return materializeBoxes(0, '', REPORT_SPECS);
}
