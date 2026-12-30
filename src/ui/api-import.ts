/**
 * Bank-statement import helpers for `sa ui`: CSV / OFX / QBO / XLSX / PDF,
 * with duplicate skipping and deterministic categorization.
 */
import { mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Books } from '../core/index.ts';
import {
  assertPdfMagicBytes,
  extractPdfForIntake,
  parseBankCsv,
  parseOfxStatement,
  readCardPdfStatement,
} from '../intake/index.ts';
import { proposeBankImportRows, type BankImportProposeResult } from '../intake/bank-import-propose.ts';
import { importXlsxEdits } from '../xlsx/index.ts';
import { importTrialBalanceCsv, shouldImportTrialBalance } from './api-buyer.ts';

/** Result of one UI file import, including duplicate-skip metadata. */
export interface UiImportResult {
  readonly format: string;
  readonly proposedIds: readonly number[];
  readonly skippedDuplicateCount: number;
  readonly warning: string | null;
  readonly trialBalance?: { readonly importedCount: number; readonly accountsCreated: number };
}

function firstHumanActor(books: Books): string {
  const human = books.actors().find((a) => a.kind === 'human');
  if (human !== undefined) return human.handle;
  books.addActor({ handle: 'owner', kind: 'human', displayName: 'Owner' }, 'system');
  return 'owner';
}

function emptyResult(format: string, proposedIds: readonly number[]): UiImportResult {
  return { format, proposedIds, skippedDuplicateCount: 0, warning: null };
}

function fromPropose(format: string, proposed: BankImportProposeResult): UiImportResult {
  return {
    format,
    proposedIds: proposed.proposedIds,
    skippedDuplicateCount: proposed.skippedDuplicateCount,
    warning: proposed.warning,
  };
}

interface ExtensionIngestOpts {
  readonly lowerName: string;
  readonly filePath: string;
  readonly bankAccount: string;
  readonly sourceNo: string;
  readonly actor: string;
}

async function ingestPdfBytes(books: Books, rawBytes: Buffer, opts: ExtensionIngestOpts): Promise<UiImportResult> {
  assertPdfMagicBytes(rawBytes);
  const cardRead = readCardPdfStatement(rawBytes, opts.filePath);
  if (cardRead.statement.rows.length > 0) {
    const rows = cardRead.statement.rows.map((r) => ({
      date: r.txnDate,
      description: r.description,
      amountCents: r.amountCents,
      fitId: r.transactionId,
    }));
    return fromPropose('pdf', proposeBankImportRows(books, rows, {
      bankAccount: opts.bankAccount,
      sourceNo: opts.sourceNo,
      actor: opts.actor,
      profile: cardRead.statement.profile,
    }));
  }
  try {
    await extractPdfForIntake(rawBytes);
  } catch (err) {
    // intentional-fallback: optional sovereign-pdf-extract plugin may not be installed for non-card PDFs
    const msg = err instanceof Error ? err.message : '';
    if (!msg.includes('sovereign-pdf-extract')) throw err;
  }
  return emptyResult('pdf', []);
}

function ofxRows(rawBytes: Buffer): { readonly date: string; readonly description: string; readonly amountCents: bigint; readonly fitId: string }[] {
  return parseOfxStatement(rawBytes.toString('utf8')).transactions.map((t) => ({
    date: t.date,
    description: t.name || t.memo,
    amountCents: t.amountCents,
    fitId: t.fitId,
  }));
}

async function ingestByExtension(
  books: Books,
  rawBytes: Buffer,
  opts: ExtensionIngestOpts,
): Promise<UiImportResult> {
  if (opts.lowerName.endsWith('.ofx') || opts.lowerName.endsWith('.qfx') || opts.lowerName.endsWith('.qbo')) {
    return fromPropose('ofx', proposeBankImportRows(books, ofxRows(rawBytes), { ...opts, profile: 'ofx' }));
  }
  if (opts.lowerName.endsWith('.pdf')) return ingestPdfBytes(books, rawBytes, opts);
  const stmt = parseBankCsv(rawBytes);
  if (stmt.realization) return emptyResult('csv', []);
  const rows = stmt.rows.map((r) => ({ date: r.date, description: r.description, amountCents: r.amountCents }));
  return fromPropose('csv', proposeBankImportRows(books, rows, { ...opts, profile: stmt.profile }));
}

/** Stages uploaded bytes under the workspace root with a sanitized filename. */
export function stageUploadedBytes(rootDir: string, filename: string, rawBytes: Buffer): { readonly safeName: string; readonly filePath: string } {
  const stagingDir = mkdtempSync(join(rootDir, '.sa-ui-import-'));
  const safeName = filename.replace(/[^a-zA-Z0-9._-]/g, '_') || 'upload.dat';
  const filePath = join(stagingDir, safeName);
  writeFileSync(filePath, rawBytes);
  return { safeName, filePath };
}

/** Imports one uploaded statement or trial-balance file into the active books. */
export function importUploadedFile(
  books: Books,
  input: {
    readonly rootDir: string;
    readonly filename: string;
    readonly rawBytes: Buffer;
    readonly bankAccount: string;
    readonly kind: string;
    readonly booksPath: string;
  },
): Promise<UiImportResult> | UiImportResult {
  const actor = firstHumanActor(books);
  const csvText = input.rawBytes.toString('utf8');
  if (shouldImportTrialBalance(input.kind, input.filename, csvText)) {
    const imported = importTrialBalanceCsv(books, csvText, actor, input.booksPath);
    return { format: 'trial-balance', proposedIds: [], skippedDuplicateCount: 0, warning: null, trialBalance: imported };
  }
  const { filePath } = stageUploadedBytes(input.rootDir, input.filename, input.rawBytes);
  const lowerName = input.filename.toLowerCase();
  if (lowerName.endsWith('.xlsx')) {
    const imported = importXlsxEdits(books, input.rawBytes, actor);
    return emptyResult('xlsx', imported.createdProposals.map((p) => p.id));
  }
  return ingestByExtension(books, input.rawBytes, {
    lowerName,
    filePath,
    bankAccount: input.bankAccount,
    sourceNo: books.addSource({ path: filePath, provenance: 'client' }, actor).displayNo,
    actor,
  });
}
