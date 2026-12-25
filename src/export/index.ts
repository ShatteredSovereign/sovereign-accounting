/**
 * Public API of the sovereign-accounting bookkeeping export module.
 * Pure, zero-I/O formatters for QuickBooks Desktop (.iif), QuickBooks Online (CSV),
 * Xero (CSV), Generic Balanced GL (CSV), and the versioned TaxSummaryJson contract.
 */
import { fail } from '../core/errors.ts';
import { exportGenericCsvAje, exportGenericCsvCoa, exportGenericCsvTb } from './generic-csv.ts';
import { exportQbdIifAje, exportQbdIifCoa } from './qbd-iif.ts';
import { exportQboCsvAje, exportQboCsvCoa, exportQboCsvTb } from './qbo-csv.ts';
import { exportTaxSummaryJson } from './tax-summary.ts';
import type { ExportOutput, ExportRequest } from './types.ts';
import { exportFreshbooksCsvAje, exportFreshbooksCsvCoa, exportFreshbooksCsvTb } from './freshbooks-csv.ts';
import { exportWaveCsvAje, exportWaveCsvCoa, exportWaveCsvTb } from './wave-csv.ts';
import { exportXeroCsvAje, exportXeroCsvCoa } from './xero-csv.ts';

export { extractBooksExportDataset, type BooksExportExtractOptions } from './books-export.ts';
export { exportGenericCsvAje, exportGenericCsvCoa, exportGenericCsvTb } from './generic-csv.ts';
export { exportQbdIifAje, exportQbdIifCoa } from './qbd-iif.ts';
export { exportQboCsvAje, exportQboCsvCoa, exportQboCsvTb } from './qbo-csv.ts';
export { exportFreshbooksCsvAje, exportFreshbooksCsvCoa, exportFreshbooksCsvTb } from './freshbooks-csv.ts';
export { exportWaveCsvAje, exportWaveCsvCoa, exportWaveCsvTb } from './wave-csv.ts';
export { exportXeroCsvAje, exportXeroCsvCoa } from './xero-csv.ts';
export {
  assertSafeObjectKeys,
  escapeCsvCell,
  escapeIifField,
  formatCentsDecimal,
  formatIifDate,
  neutralizeFormulaCell,
  validateBalancedEntry,
  validateTrialBalance,
} from './sanitize.ts';
export {
  TAX_HANDOFF_SCHEMA_VERSION,
  buildTaxHandoffContract,
  exportTaxHandoffJson,
  verifyTaxHandoffIntegrity,
  type SerializedSixColumnRow,
  type SourceProvenanceRef,
  type TaxHandoffContract,
  type TaxHandoffInput,
  type TaxLineMapping,
} from './tax-handoff.ts';
export {
  buildTaxSummaryJson,
  exportTaxSummaryJson,
  verifyTaxSummaryIntegrity,
} from './tax-summary.ts';
export {
  DEFAULT_CURRENCY,
  EXPORT_DOCUMENT_TYPES,
  EXPORT_FORMATS,
  MAX_PENNY_TOLERANCE_CENTS,
  TAX_SUMMARY_SCHEMA_VERSION,
  type ExportAccount,
  type ExportDataset,
  type ExportDocumentType,
  type ExportFormat,
  type ExportJournalEntry,
  type ExportJournalLine,
  type ExportOutput,
  type ExportRequest,
  type ExportTrialBalance,
  type ExportTrialBalanceRow,
  type TaxCategoryRollup,
  type TaxSummaryAccountLine,
  type TaxSummaryAjeItem,
  type TaxSummaryEntity,
  type TaxSummaryInput,
  type TaxSummaryIntegrity,
  type TaxSummaryJson,
  type TaxSummaryTotals,
} from './types.ts';

function requireField<T>(value: T | undefined, name: string): T {
  if (value === undefined) fail('INVALID_INPUT', `export dataset is missing required "${name}"`);
  return value;
}

type ExportHandler = (req: ExportRequest) => ExportOutput;

const DISPATCH: Readonly<Record<string, ExportHandler>> = {
  'qbd-iif:aje': (r) => exportQbdIifAje(requireField(r.dataset.entries, 'entries'), r.maxImbalanceCents),
  'qbd-iif:coa': (r) => exportQbdIifCoa(requireField(r.dataset.accounts, 'accounts')),
  'qbo-csv:aje': (r) => exportQboCsvAje(requireField(r.dataset.entries, 'entries'), r.maxImbalanceCents),
  'qbo-csv:coa': (r) => exportQboCsvCoa(requireField(r.dataset.accounts, 'accounts')),
  'qbo-csv:tb': (r) => exportQboCsvTb(requireField(r.dataset.trialBalance, 'trialBalance'), r.maxImbalanceCents),
  'xero-csv:aje': (r) => exportXeroCsvAje(requireField(r.dataset.entries, 'entries'), r.maxImbalanceCents),
  'xero-csv:coa': (r) => exportXeroCsvCoa(requireField(r.dataset.accounts, 'accounts')),
  'wave-csv:aje': (r) => exportWaveCsvAje(requireField(r.dataset.entries, 'entries'), r.maxImbalanceCents),
  'wave-csv:coa': (r) => exportWaveCsvCoa(requireField(r.dataset.accounts, 'accounts')),
  'wave-csv:tb': (r) => exportWaveCsvTb(requireField(r.dataset.trialBalance, 'trialBalance'), r.maxImbalanceCents),
  'freshbooks-csv:aje': (r) => exportFreshbooksCsvAje(requireField(r.dataset.entries, 'entries'), r.maxImbalanceCents),
  'freshbooks-csv:coa': (r) => exportFreshbooksCsvCoa(requireField(r.dataset.accounts, 'accounts')),
  'freshbooks-csv:tb': (r) => exportFreshbooksCsvTb(requireField(r.dataset.trialBalance, 'trialBalance'), r.maxImbalanceCents),
  'generic-csv:aje': (r) => exportGenericCsvAje(requireField(r.dataset.entries, 'entries'), r.maxImbalanceCents),
  'generic-csv:coa': (r) => exportGenericCsvCoa(requireField(r.dataset.accounts, 'accounts')),
  'generic-csv:tb': (r) => exportGenericCsvTb(requireField(r.dataset.trialBalance, 'trialBalance'), r.maxImbalanceCents),
  'tax-summary-json:tax-summary': (r) =>
    exportTaxSummaryJson(requireField(r.dataset.taxSummary, 'taxSummary'), r.maxImbalanceCents),
};

/**
 * Unified dispatcher for all supported bookkeeping-software exports and TaxSummaryJson.
 * Rejects unsupported format/document-type combinations and unbalanced entries.
 */
export function exportBookkeeping(request: ExportRequest): ExportOutput {
  const key = `${request.format}:${request.type}`;
  const handler = Object.hasOwn(DISPATCH, key) ? DISPATCH[key] : undefined;
  if (handler === undefined) {
    fail(
      'INVALID_INPUT',
      `unsupported export combination format="${request.format}" type="${request.type}"`,
    );
  }
  return handler(request);
}
