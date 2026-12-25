/**
 * CLI command for bookkeeping-software exports (QuickBooks Desktop IIF, QuickBooks Online CSV,
 * Xero CSV, Generic Balanced GL CSV) and the versioned TaxSummaryJson handoff contract.
 */
import { randomUUID } from 'node:crypto';
import { closeSync, fsyncSync, lstatSync, openSync, renameSync, rmSync, writeSync } from 'node:fs';
import type { EntryKind } from '../core/events.ts';
import {
  EXPORT_DOCUMENT_TYPES,
  EXPORT_FORMATS,
  exportBookkeeping,
  extractBooksExportDataset,
  type BooksExportExtractOptions,
  type ExportDocumentType,
  type ExportFormat,
} from '../export/index.ts';
import { json, need, opt, UsageError, type Ctx } from './context.ts';

const VALID_KINDS = new Set<string>(['book', 'adjusting', 'reversing', 'opening', 'all']);

function parseFormat(raw: string): ExportFormat {
  if (!(EXPORT_FORMATS as readonly string[]).includes(raw)) {
    throw new UsageError(`--format must be one of: ${EXPORT_FORMATS.join(', ')}`);
  }
  return raw as ExportFormat;
}

function parseDocType(raw: string): ExportDocumentType {
  if (!(EXPORT_DOCUMENT_TYPES as readonly string[]).includes(raw)) {
    throw new UsageError(`--type must be one of: ${EXPORT_DOCUMENT_TYPES.join(', ')}`);
  }
  return raw as ExportDocumentType;
}

function parseEntryKind(raw: string | undefined, docType: ExportDocumentType): EntryKind | 'all' {
  if (raw === undefined) return docType === 'aje' ? 'adjusting' : 'all';
  if (!VALID_KINDS.has(raw)) {
    throw new UsageError('--kind must be adjusting, book, reversing, opening, or all');
  }
  return raw as EntryKind | 'all';
}

function parseTaxYear(raw: string | undefined): number | undefined {
  if (raw === undefined) return undefined;
  if (!/^[0-9]{4}$/.test(raw)) throw new UsageError('--tax-year must be a four-digit year');
  return Number(raw);
}

function buildExtractOptions(c: Ctx, docType: ExportDocumentType): BooksExportExtractOptions {
  const from = opt(c, 'from');
  const to = opt(c, 'to');
  const asOf = opt(c, 'as-of');
  const entityName = opt(c, 'entity');
  const taxYear = parseTaxYear(opt(c, 'tax-year'));
  return {
    kind: parseEntryKind(opt(c, 'kind'), docType),
    ...(from === undefined ? {} : { from }),
    ...(to === undefined ? {} : { to }),
    ...(asOf === undefined ? {} : { asOf }),
    ...(entityName === undefined ? {} : { entity: { name: entityName } }),
    ...(taxYear === undefined ? {} : { taxYear }),
  };
}

function rejectSymlinkTarget(outPath: string): void {
  try {
    if (lstatSync(outPath).isSymbolicLink()) {
      throw new UsageError(`refusing to overwrite symbolic link: ${outPath}`);
    }
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw err;
  }
}

function writeExportAtomic(outPath: string, content: string): void {
  rejectSymlinkTarget(outPath);
  const tmpPath = `${outPath}.${String(process.pid)}.${randomUUID()}.tmp`;
  try {
    const fd = openSync(tmpPath, 'wx', 0o600);
    try {
      writeSync(fd, content, null, 'utf8');
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    renameSync(tmpPath, outPath);
  } catch (err) {
    rmSync(tmpPath, { force: true });
    throw err;
  }
}

/** Handles `sa export --format ... --type ... [--out FILE] [--json]`. */
export const exportCommand = (c: Ctx): number => {
  const format = parseFormat(need(c, 'format', EXPORT_FORMATS.join('|')));
  const docType = parseDocType(need(c, 'type', EXPORT_DOCUMENT_TYPES.join('|')));
  const dataset = extractBooksExportDataset(c.books, buildExtractOptions(c, docType));
  const result = exportBookkeeping({ format, type: docType, dataset });
  const outPath = opt(c, 'out');
  if (outPath !== undefined) {
    writeExportAtomic(outPath, result.content);
  }
  if (c.opts.json) {
    c.io.out(
      json({
        format: result.format,
        type: result.type,
        mimeType: result.mimeType,
        extension: result.extension,
        recordCount: result.recordCount,
        balanced: result.balanced,
        totalDebitCents: result.totalDebitCents,
        totalCreditCents: result.totalCreditCents,
        ...(outPath === undefined ? { content: result.content } : { outPath }),
      }),
    );
    return 0;
  }
  if (outPath !== undefined) {
    c.io.out(`Wrote ${result.format} (${result.type}, ${String(result.recordCount)} records) to ${outPath}`);
    return 0;
  }
  c.io.out(result.content.replace(/\n$/, ''));
  return 0;
};
