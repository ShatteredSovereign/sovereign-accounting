/**
 * Bank-statement import helpers for `sa ui`: CSV / OFX / QBO / XLSX / PDF / images,
 * payout summaries, vendor rosters, with duplicate skipping. Every file is stored
 * or reported; nothing is dropped silently.
 */
import { mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Books } from '../core/index.ts';
import { hashFile, toHex } from '../core/hash.ts';
import { classifyUpload, type UploadKind } from '../intake/classify-upload.ts';
import {
  parseBankCsv,
  parseOfxStatement,
  readCardPdfStatement,
} from '../intake/index.ts';
import { proposeBankImportRows, type BankImportProposeResult } from '../intake/bank-import-propose.ts';
import { propertyTagsByLine } from '../intake/property-tag.ts';
import { importVendorRoster, proposePayoutCsv, tagProposalClass } from '../close/workpapers.ts';
import { appendIntakeItems, type CloseIntakeItem } from '../close/register.ts';
import { importXlsxEdits } from '../xlsx/index.ts';
import { importTrialBalanceCsv, shouldImportTrialBalance } from './api-buyer.ts';

/** Result of one UI file import, including duplicate-skip metadata. */
export interface UiImportResult {
  readonly format: string;
  readonly proposedIds: readonly number[];
  readonly skippedDuplicateCount: number;
  readonly warning: string | null;
  readonly trialBalance?: { readonly importedCount: number; readonly accountsCreated: number };
  readonly intake: CloseIntakeItem;
}

function firstHumanActor(books: Books): string {
  const human = books.actors().find((a) => a.kind === 'human');
  if (human !== undefined) return human.handle;
  books.addActor({ handle: 'owner', kind: 'human', displayName: 'Owner' }, 'system');
  return 'owner';
}

function item(partial: CloseIntakeItem): CloseIntakeItem {
  return partial;
}

function fromPropose(format: string, filename: string, sourceNo: string, proposed: BankImportProposeResult): UiImportResult {
  return {
    format,
    proposedIds: proposed.proposedIds,
    skippedDuplicateCount: proposed.skippedDuplicateCount,
    warning: proposed.warning,
    intake: item({
      filename, kind: format, sourceNo, status: proposed.proposedIds.length > 0 ? 'proposed' : 'stored',
      proposedCount: proposed.proposedIds.length,
      message: proposed.warning ?? (proposed.proposedIds.length > 0 ? 'Rows proposed for review' : 'Stored; no new rows to propose'),
    }),
  };
}

interface ExtensionIngestOpts {
  readonly lowerName: string;
  readonly filePath: string;
  readonly bankAccount: string;
  readonly sourceNo: string;
  readonly actor: string;
  readonly filename: string;
  readonly booksPath: string;
}

function ingestPdfBytes(books: Books, rawBytes: Buffer, opts: ExtensionIngestOpts): UiImportResult {
  const cardRead = readCardPdfStatement(rawBytes, opts.filePath);
  if (cardRead.statement.rows.length > 0) {
    const rows = cardRead.statement.rows.map((r) => ({
      date: r.txnDate,
      description: r.description,
      amountCents: r.amountCents,
      fitId: r.transactionId,
    }));
    return fromPropose('pdf', opts.filename, opts.sourceNo, proposeBankImportRows(books, rows, {
      bankAccount: opts.bankAccount,
      sourceNo: opts.sourceNo,
      actor: opts.actor,
      profile: cardRead.statement.profile,
    }));
  }
  return {
    format: 'pdf', proposedIds: [], skippedDuplicateCount: 0,
    warning: 'Stored as a source document. Enter amounts on Close Workpapers if this PDF is an invoice, loan, payroll, or prior-year return.',
    intake: item({
      filename: opts.filename, kind: 'pdf', sourceNo: opts.sourceNo, status: 'stored', proposedCount: 0,
      message: 'Stored for review. This PDF is not a card statement, so no cash rows were proposed.',
    }),
  };
}

function ofxRows(rawBytes: Buffer): { readonly date: string; readonly description: string; readonly amountCents: bigint; readonly fitId: string }[] {
  return parseOfxStatement(rawBytes.toString('utf8')).transactions.map((t) => ({
    date: t.date,
    description: t.name || t.memo,
    amountCents: t.amountCents,
    fitId: t.fitId,
  }));
}

function applyPropertyTags(booksPath: string, bytes: Buffer, proposedIds: readonly number[], stmtLines: readonly number[]): void {
  const tags = propertyTagsByLine(bytes);
  if (tags.size === 0) return;
  for (let i = 0; i < proposedIds.length; i += 1) {
    const line = stmtLines[i];
    const id = proposedIds[i];
    if (line === undefined || id === undefined) continue;
    const tag = tags.get(line);
    if (tag !== undefined) tagProposalClass(booksPath, id, tag);
  }
}

function ingestBankCsv(books: Books, rawBytes: Buffer, opts: ExtensionIngestOpts): UiImportResult {
  const stmt = parseBankCsv(rawBytes);
  if (stmt.realization) {
    return {
      format: 'realization-csv', proposedIds: [], skippedDuplicateCount: 0,
      warning: 'Tax-lot realization file stored. Cash stays on the activity CSV.',
      intake: item({
        filename: opts.filename, kind: 'realization-csv', sourceNo: opts.sourceNo, status: 'stored', proposedCount: 0,
        message: '1099-B / 1099-DA lots stored; cash is not proposed from this file.',
      }),
    };
  }
  if (stmt.errorCount > 0) {
    const first = stmt.errors[0]?.message ?? 'unreadable row';
    return {
      format: 'csv', proposedIds: [], skippedDuplicateCount: 0,
      warning: `CSV stored but not proposed: ${first}`,
      intake: item({
        filename: opts.filename, kind: 'bank-csv', sourceNo: opts.sourceNo, status: 'unparsed', proposedCount: 0,
        message: `CSV stored but not proposed: ${first}`,
      }),
    };
  }
  const rows = stmt.rows.map((r) => ({ date: r.date, description: r.description, amountCents: r.amountCents, fitId: r.transactionId }));
  const proposed = proposeBankImportRows(books, rows, { ...opts, profile: stmt.profile });
  applyPropertyTags(opts.booksPath, rawBytes, proposed.proposedIds, stmt.rows.map((r) => r.line));
  return fromPropose('csv', opts.filename, opts.sourceNo, proposed);
}

function storedResult(kind: UploadKind, filename: string, sourceNo: string, message: string): UiImportResult {
  return {
    format: kind, proposedIds: [], skippedDuplicateCount: 0, warning: message,
    intake: item({ filename, kind, sourceNo, status: kind === 'unparsed' ? 'unparsed' : 'stored', proposedCount: 0, message }),
  };
}

function ingestPayout(books: Books, rawBytes: Buffer, opts: ExtensionIngestOpts): UiImportResult {
  const ids = proposePayoutCsv(books, rawBytes);
  return {
    format: 'payout-csv', proposedIds: ids, skippedDuplicateCount: 0, warning: null,
    intake: item({ filename: opts.filename, kind: 'payout-csv', sourceNo: opts.sourceNo, status: 'proposed', proposedCount: ids.length, message: 'Payout gross-up entries proposed' }),
  };
}

function ingestStoredKind(kind: UploadKind, rawBytes: Buffer, opts: ExtensionIngestOpts): UiImportResult | null {
  if (kind === 'vendor-roster') {
    importVendorRoster(opts.booksPath, rawBytes);
    return storedResult(kind, opts.filename, opts.sourceNo, 'Vendor roster stored on the 1099 workpaper');
  }
  if (kind === 'image') return storedResult(kind, opts.filename, opts.sourceNo, 'Image stored. Open it in Source Preview and enter amounts on Close Workpapers.');
  if (kind === 'text') return storedResult(kind, opts.filename, opts.sourceNo, 'Text stored. Open it in Source Preview.');
  return null;
}

function ingestClassified(books: Books, rawBytes: Buffer, kind: UploadKind, opts: ExtensionIngestOpts): UiImportResult {
  if (kind === 'ofx') return fromPropose('ofx', opts.filename, opts.sourceNo, proposeBankImportRows(books, ofxRows(rawBytes), { ...opts, profile: 'ofx' }));
  if (kind === 'card-pdf' || kind === 'pdf') return ingestPdfBytes(books, rawBytes, opts);
  if (kind === 'payout-csv') return ingestPayout(books, rawBytes, opts);
  if (kind === 'bank-csv' || kind === 'realization-csv') return ingestBankCsv(books, rawBytes, opts);
  return ingestStoredKind(kind, rawBytes, opts) ?? storedResult('unparsed', opts.filename, opts.sourceNo, 'File stored. This type could not be parsed; it was not dropped.');
}

/** Stages uploaded bytes under the workspace root with a sanitized filename. */
export function stageUploadedBytes(rootDir: string, filename: string, rawBytes: Buffer): { readonly safeName: string; readonly filePath: string } {
  const stagingDir = mkdtempSync(join(rootDir, '.sa-ui-import-'));
  const safeName = filename.replace(/[^a-zA-Z0-9._-]/g, '_') || 'upload.dat';
  const filePath = join(stagingDir, safeName);
  writeFileSync(filePath, rawBytes);
  return { safeName, filePath };
}

function storeOrDuplicate(books: Books, filePath: string, actor: string): { sourceNo: string; duplicate: boolean } {
  const hex = toHex(hashFile(filePath).sha256);
  const existing = books.sourceBySha256(hex);
  if (existing !== null) return { sourceNo: existing.displayNo, duplicate: true };
  return { sourceNo: books.addSource({ path: filePath, provenance: 'client' }, actor).displayNo, duplicate: false };
}

interface UploadInput {
  readonly rootDir: string;
  readonly filename: string;
  readonly rawBytes: Buffer;
  readonly bankAccount: string;
  readonly kind: string;
  readonly booksPath: string;
}

function recordIntake(booksPath: string, intake: CloseIntakeItem): CloseIntakeItem {
  appendIntakeItems(booksPath, [intake]);
  return intake;
}

function parseErrorResult(booksPath: string, filename: string, sourceNo: string, err: unknown): UiImportResult {
  const message = err instanceof Error ? err.message : String(err);
  const intake = recordIntake(booksPath, item({
    filename, kind: 'error', sourceNo, status: 'error', proposedCount: 0,
    message: `Stored as ${sourceNo}, but could not parse: ${message}`,
  }));
  return { format: 'error', proposedIds: [], skippedDuplicateCount: 0, warning: intake.message, intake };
}

function importTrialBalanceUpload(books: Books, input: UploadInput, actor: string): UiImportResult {
  const imported = importTrialBalanceCsv(books, input.rawBytes.toString('utf8'), actor, input.booksPath);
  const intake = recordIntake(input.booksPath, item({
    filename: input.filename, kind: 'trial-balance', sourceNo: null, status: 'proposed',
    proposedCount: imported.importedCount, message: `Opening trial balance imported (${String(imported.importedCount)} accounts)`,
  }));
  return { format: 'trial-balance', proposedIds: [], skippedDuplicateCount: 0, warning: null, trialBalance: imported, intake };
}

function xlsxStatus(duplicate: boolean, proposed: number): CloseIntakeItem['status'] {
  if (duplicate) return 'duplicate';
  return proposed > 0 ? 'proposed' : 'stored';
}

function importXlsxUpload(books: Books, input: UploadInput, actor: string, filePath: string): UiImportResult {
  try {
    const imported = importXlsxEdits(books, input.rawBytes, actor);
    const storedXlsx = storeOrDuplicate(books, filePath, actor);
    const ids = imported.createdProposals.map((p) => p.id);
    const message = storedXlsx.duplicate ? `Already stored as ${storedXlsx.sourceNo}` : 'Spreadsheet imported';
    const intake = recordIntake(input.booksPath, item({
      filename: input.filename, kind: 'xlsx', sourceNo: storedXlsx.sourceNo,
      status: xlsxStatus(storedXlsx.duplicate, ids.length), proposedCount: ids.length, message,
    }));
    return { format: 'xlsx', proposedIds: ids, skippedDuplicateCount: storedXlsx.duplicate ? 1 : 0, warning: storedXlsx.duplicate ? intake.message : null, intake };
  } catch (err) {
    return parseErrorResult(input.booksPath, input.filename, storeOrDuplicate(books, filePath, actor).sourceNo, err);
  }
}

function importStoredUpload(books: Books, input: UploadInput, actor: string, filePath: string): UiImportResult {
  const stored = storeOrDuplicate(books, filePath, actor);
  if (stored.duplicate) {
    const intake = recordIntake(input.booksPath, item({
      filename: input.filename, kind: 'duplicate', sourceNo: stored.sourceNo, status: 'duplicate', proposedCount: 0,
      message: `Already stored as ${stored.sourceNo}`,
    }));
    return { format: 'duplicate', proposedIds: [], skippedDuplicateCount: 1, warning: intake.message, intake };
  }
  try {
    const kind = classifyUpload(input.filename, input.rawBytes);
    const result = ingestClassified(books, input.rawBytes, kind, {
      lowerName: input.filename.toLowerCase(), filePath, bankAccount: input.bankAccount,
      sourceNo: stored.sourceNo, actor, filename: input.filename, booksPath: input.booksPath,
    });
    appendIntakeItems(input.booksPath, [result.intake]);
    return result;
  } catch (err) {
    return parseErrorResult(input.booksPath, input.filename, stored.sourceNo, err);
  }
}

/** Imports one uploaded statement or document into the active books. Failures stay visible. */
export function importUploadedFile(books: Books, input: UploadInput): UiImportResult {
  const actor = firstHumanActor(books);
  const csvText = input.rawBytes.toString('utf8');
  if (shouldImportTrialBalance(input.kind, input.filename, csvText) || classifyUpload(input.filename, input.rawBytes) === 'trial-balance') {
    return importTrialBalanceUpload(books, input, actor);
  }
  const { filePath } = stageUploadedBytes(input.rootDir, input.filename, input.rawBytes);
  if (classifyUpload(input.filename, input.rawBytes) === 'xlsx') return importXlsxUpload(books, input, actor, filePath);
  return importStoredUpload(books, input, actor, filePath);
}
