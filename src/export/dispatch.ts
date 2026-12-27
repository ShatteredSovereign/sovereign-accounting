/**
 * Unified export format dispatcher for all supported bookkeeping-software exports.
 */
import { fail } from '../core/errors.ts';
import { exportFreshbooksCsvAje, exportFreshbooksCsvCoa, exportFreshbooksCsvTb } from './freshbooks-csv.ts';
import { exportGenericCsvAje, exportGenericCsvCoa, exportGenericCsvTb } from './generic-csv.ts';
import { exportQbdIifAje, exportQbdIifCoa, exportQbdIifTb } from './qbd-iif.ts';
import { exportQboCsvAje, exportQboCsvCoa, exportQboCsvTb } from './qbo-csv.ts';
import { exportTaxSummaryJson } from './tax-summary.ts';
import type { ExportAccount, ExportJournalEntry, ExportOutput, ExportRequest, ExportTrialBalance } from './types.ts';
import { exportWaveCsvAje, exportWaveCsvCoa, exportWaveCsvTb } from './wave-csv.ts';
import { exportXeroCsvAje, exportXeroCsvCoa, exportXeroCsvTb } from './xero-csv.ts';

function requireField<T>(value: T | undefined, name: string): T {
  if (value === undefined) fail('INVALID_INPUT', `export dataset is missing required "${name}"`);
  return value;
}

interface FormatWriters {
  readonly aje: (entries: readonly ExportJournalEntry[], maxImbalanceCents?: bigint) => ExportOutput;
  readonly coa: (accounts: readonly ExportAccount[]) => ExportOutput;
  readonly tb: (tb: ExportTrialBalance, maxImbalanceCents?: bigint) => ExportOutput;
}

const WRITERS: Readonly<Record<string, FormatWriters>> = {
  'qbd-iif': { aje: exportQbdIifAje, coa: exportQbdIifCoa, tb: exportQbdIifTb },
  'qbo-csv': { aje: exportQboCsvAje, coa: exportQboCsvCoa, tb: exportQboCsvTb },
  'xero-csv': { aje: exportXeroCsvAje, coa: exportXeroCsvCoa, tb: exportXeroCsvTb },
  'wave-csv': { aje: exportWaveCsvAje, coa: exportWaveCsvCoa, tb: exportWaveCsvTb },
  'freshbooks-csv': { aje: exportFreshbooksCsvAje, coa: exportFreshbooksCsvCoa, tb: exportFreshbooksCsvTb },
  'generic-csv': { aje: exportGenericCsvAje, coa: exportGenericCsvCoa, tb: exportGenericCsvTb },
};

function writeFormat(writers: FormatWriters, request: ExportRequest): ExportOutput {
  if (request.type === 'aje') {
    return writers.aje(requireField(request.dataset.entries, 'entries'), request.maxImbalanceCents);
  }
  if (request.type === 'coa') return writers.coa(requireField(request.dataset.accounts, 'accounts'));
  if (request.type === 'tb') {
    return writers.tb(requireField(request.dataset.trialBalance, 'trialBalance'), request.maxImbalanceCents);
  }
  fail('INVALID_INPUT', `unsupported export combination format="${request.format}" type="${request.type}"`);
}

/**
 * Unified dispatcher for all supported bookkeeping-software exports and TaxSummaryJson.
 * Rejects unsupported format/document-type combinations and unbalanced entries.
 */
export function exportBookkeeping(request: ExportRequest): ExportOutput {
  if (request.format === 'tax-summary-json' && request.type === 'tax-summary') {
    return exportTaxSummaryJson(requireField(request.dataset.taxSummary, 'taxSummary'), request.maxImbalanceCents);
  }
  const writers = Object.hasOwn(WRITERS, request.format) ? WRITERS[request.format] : undefined;
  if (writers === undefined) {
    fail(
      'INVALID_INPUT',
      `unsupported export combination format="${request.format}" type="${request.type}"`,
    );
  }
  return writeFormat(writers, request);
}
