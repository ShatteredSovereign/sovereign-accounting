/**
 * Reads a stored intake source (bank/card CSV or credit-card PDF) and, when
 * accounts are given, turns kept rows into unposted proposals.
 */
import { readFileSync } from 'node:fs';
import type { Books, SourceDoc } from '../core/books.ts';
import type { Json } from '../core/canonical.ts';
import { SaError } from '../core/errors.ts';
import { resolveStoredPath } from '../core/source-docs.ts';
import type { DateOrder } from './bank-csv/dates.ts';
import { parseBankCsv, type BankStatement } from './bank-csv/parse.ts';
import { looksLikeCardStatement, readCardPdfStatement } from './card-pdf.ts';
import { scanStatementRows } from './sanitize-rows.ts';
import {
  bankRowToIntake,
  cardRowToIntake,
  cardStatementAsBank,
  identityChecks,
  prepareStatementRows,
  proposeIntakeRows,
  type IntakeStatementRow,
} from './statement-rows.ts';

/** Identifier and version of the bank CSV extractor, recorded with every extraction it makes. */
export const EXTRACTOR_ID = 'bank-csv@1';
/** Identifier and version of the credit-card PDF extractor. */
export const CARD_PDF_EXTRACTOR_ID = 'card-pdf@1';
const MAX_REPORTED_ERRORS = 5;

/** Outcome of reading one stored source: proposals, notes, and the parsed statement. */
export interface StoredRead {
  readonly proposals: { first: number; last: number } | null;
  readonly notes: string[];
  readonly statement: BankStatement | null;
}

/** Options and accounts needed to extract one stored source. */
export interface ExtractStoredCtx {
  readonly books: Books;
  readonly options: {
    readonly by: string;
    readonly profile?: string;
    readonly dateOrder?: DateOrder;
    readonly taxYear?: number;
    readonly cardSign?: import('./card-sign.ts').CardSignOption;
  };
  readonly accounts: { readonly bank: string; readonly offset: string } | null;
}

interface ProposeJob {
  readonly ctx: ExtractStoredCtx;
  readonly src: SourceDoc;
  readonly st: BankStatement;
  readonly extractor: string;
  readonly rows: readonly IntakeStatementRow[];
}

function extractionChecks(
  st: BankStatement,
  accounts: { readonly bank: string; readonly offset: string } | null,
): Json {
  const report = extractionReport(st);
  if (accounts === null || report === null || typeof report !== 'object' || Array.isArray(report)) return report;
  return { ...report, bankAccount: accounts.bank };
}

function referenceOnlyPdf(): StoredRead {
  return {
    proposals: null,
    statement: null,
    notes: ['stored as a PDF source that proposals can cite; text is not read from it yet (OCR comes in a later phase)'],
  };
}

function parseStoredStatement(ctx: ExtractStoredCtx, src: SourceDoc): { st: BankStatement } | { error: string } {
  try {
    const bytes = readFileSync(resolveStoredPath(ctx.books.dir, src.storedPath));
    const opts = {
      ...(ctx.options.profile === undefined ? {} : { profile: ctx.options.profile }),
      ...(ctx.options.dateOrder === undefined ? {} : { dateOrder: ctx.options.dateOrder }),
    };
    return { st: parseBankCsv(bytes, opts) };
  } catch (err) {
    if (!(err instanceof SaError)) throw err;
    return { error: 'stored, but not read as a bank or card CSV: ' + err.message };
  }
}

function proposePreparedRows(job: ProposeJob): StoredRead {
  const prepared = prepareStatementRows(
    job.ctx.books, job.rows, job.ctx.options.taxYear, job.ctx.accounts?.bank,
  );
  const notes = [...prepared.notes];
  const accounts = job.ctx.accounts;
  const proposals = prepared.propose.length === 0 || accounts === null
    ? null
    : proposeIntakeRows({
      books: job.ctx.books, src: job.src, rows: prepared.propose, accounts, by: job.ctx.options.by, profile: job.st.profile,
      ...(job.ctx.options.cardSign === undefined ? {} : { cardSign: job.ctx.options.cardSign }),
    });
  job.ctx.books.recordExtraction(
    {
      source: job.src.displayNo,
      extractor: job.extractor,
      profile: job.st.profile,
      rowCount: job.st.rows.length,
      proposals,
      checks: identityChecks(prepared, extractionChecks(job.st, accounts)),
    },
    job.ctx.options.by,
  );
  if (prepared.propose.length === 0) notes.push('no rows left to propose after dedupe and tax-year cutoff');
  return { proposals, statement: job.st, notes };
}

function unreadRowsNote(st: BankStatement): string {
  const sample = st.errors.slice(0, MAX_REPORTED_ERRORS).map((e) => 'line ' + String(e.line) + ': ' + e.message).join('; ');
  return String(st.errorCount) + ' row(s) could not be read, so no entries were proposed from this file: ' + sample;
}

function realizationCashNote(lotCount: number): string {
  return `${String(lotCount)} tax lot(s) read from a 1099-B/1099-DA realization report; `
    + 'cash proposals come from the brokerage or exchange activity CSV, so these lots were not proposed to the cash account';
}

function recordRealizationExtract(job: ProposeJob, notes: string[]): StoredRead {
  const prepared = prepareStatementRows(
    job.ctx.books, job.rows, job.ctx.options.taxYear, job.ctx.accounts?.bank,
  );
  job.ctx.books.recordExtraction(
    {
      source: job.src.displayNo,
      extractor: job.extractor,
      profile: job.st.profile,
      rowCount: job.st.rows.length,
      proposals: null,
      checks: identityChecks(prepared, extractionChecks(job.st, job.ctx.accounts)),
    },
    job.ctx.options.by,
  );
  return {
    proposals: null,
    statement: job.st,
    notes: [...notes, ...prepared.notes, realizationCashNote(job.st.rows.length)],
  };
}

function finishExtract(job: ProposeJob, notes: string[]): StoredRead {
  if (job.st.errorCount > 0) return { proposals: null, statement: job.st, notes: [...notes, unreadRowsNote(job.st)] };
  if (job.st.rows.length === 0) return { proposals: null, statement: job.st, notes: [...notes, 'no transaction rows found'] };
  if (job.st.realization) {
    if (job.ctx.accounts === null) {
      return { proposals: null, statement: job.st, notes: [...notes, realizationCashNote(job.st.rows.length)] };
    }
    return recordRealizationExtract(job, notes);
  }
  if (job.ctx.accounts === null) {
    return {
      proposals: null,
      statement: job.st,
      notes: [...notes, String(job.st.rows.length) + ' rows read; run intake again with --bank-account and --offset-account to propose entries'],
    };
  }
  const proposed = proposePreparedRows(job);
  return { ...proposed, notes: [...notes, ...proposed.notes] };
}

function extractCsv(ctx: ExtractStoredCtx, src: SourceDoc): StoredRead {
  const parsed = parseStoredStatement(ctx, src);
  if ('error' in parsed) return { proposals: null, statement: null, notes: [parsed.error] };
  const { st } = parsed;
  const notes = [...st.assumptions, ...scanStatementRows(st)];
  return finishExtract({ ctx, src, st, extractor: EXTRACTOR_ID, rows: st.rows.map(bankRowToIntake) }, notes);
}

function unreadCardPdf(text: string, rowCount: number, errorCount: number): boolean {
  if (!looksLikeCardStatement(text)) return true;
  return rowCount === 0 && errorCount === 0;
}

function extractPdf(ctx: ExtractStoredCtx, src: SourceDoc): StoredRead {
  const stored = resolveStoredPath(ctx.books.dir, src.storedPath);
  try {
    const bytes = readFileSync(stored);
    const read = readCardPdfStatement(bytes, stored, undefined, ctx.options.cardSign ?? 'auto');
    if (unreadCardPdf(read.text, read.statement.rows.length, read.statement.errors.length)) return referenceOnlyPdf();
    const st = cardStatementAsBank(read.statement);
    const notes = [
      ...st.assumptions,
      `read ${String(st.rows.length)} credit-card row(s) from PDF via ${read.extractorId}; txn_date and post_date kept`,
    ];
    return finishExtract({
      ctx, src, st, extractor: CARD_PDF_EXTRACTOR_ID, rows: read.statement.rows.map(cardRowToIntake),
    }, notes);
  } catch (err) {
    if (!(err instanceof SaError)) throw err;
    return referenceOnlyPdf();
  }
}

/** Reads a stored CSV or PDF source and optionally proposes entries. */
export function readStoredSource(ctx: ExtractStoredCtx, src: SourceDoc, kind: 'bank_csv' | 'pdf' | 'image'): StoredRead {
  if (kind === 'bank_csv') return extractCsv(ctx, src);
  if (kind === 'pdf') return extractPdf(ctx, src);
  return {
    proposals: null,
    statement: null,
    notes: ['stored as an image source that proposals can cite; text is not read from it yet (OCR comes in a later phase)'],
  };
}

/** What the journal keeps about one extraction: the layout, the guesses and the checks. */
export function extractionReport(st: BankStatement): Json {
  return JSON.parse(JSON.stringify({
    profile: st.profile, encoding: st.encoding, headerLine: st.headerLine, dateOrder: st.dateOrder, dateOrderAssumed: st.dateOrderAssumed,
    assumptions: st.assumptions, skipped: st.skipped, skippedCount: st.skippedCount, ...st.checks,
  })) as Json;
}
