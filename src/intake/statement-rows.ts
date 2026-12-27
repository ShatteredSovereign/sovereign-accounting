/**
 * Shared intake helpers: turn parsed statement rows into proposals, drop
 * cross-file duplicates, and apply a tax-year cutoff keyed by txn_date.
 */
import type { Books, SourceDoc } from '../core/books.ts';
import type { Json } from '../core/canonical.ts';
import { runChecks } from './bank-csv/checks.ts';
import type { BankRow, BankStatement } from './bank-csv/parse.ts';
import type { CardStatement, CardStatementRow } from './card-statement.ts';
import { dedupeStatementRows, seenStatementIds } from './cross-file-dedupe.ts';
import { splitRowsByTaxYear, taxYearSplitNotes, type TaxYearSplit } from './tax-year-split.ts';

/** One row intake can propose, with both dates and a stable identity. */
export interface IntakeStatementRow {
  readonly line: number;
  readonly page: number | null;
  readonly date: string;
  readonly txnDate: string;
  readonly postDate: string;
  readonly description: string;
  readonly amountCents: bigint;
  readonly quote: string | null;
  readonly transactionId: string;
  readonly contentHash: string;
}

/** Outcome of filtering parsed rows for proposals. */
export interface PreparedRows {
  readonly propose: readonly IntakeStatementRow[];
  readonly notes: readonly string[];
  readonly transactionIds: readonly string[];
  readonly contentHashes: readonly string[];
  readonly split: TaxYearSplit<IntakeStatementRow> | null;
  readonly duplicateCount: number;
}

/** Maps a bank CSV row onto the shared intake row shape. */
export function bankRowToIntake(row: BankRow): IntakeStatementRow {
  return {
    line: row.line,
    page: null,
    date: row.txnDate,
    txnDate: row.txnDate,
    postDate: row.postDate,
    description: row.description,
    amountCents: row.amountCents,
    quote: row.quote,
    transactionId: row.transactionId,
    contentHash: row.contentHash,
  };
}

/** Maps a card PDF row onto the shared intake row shape. PDF quotes stay unchecked, so quote is null. */
export function cardRowToIntake(row: CardStatementRow): IntakeStatementRow {
  return {
    line: row.line,
    page: row.page,
    date: row.txnDate,
    txnDate: row.txnDate,
    postDate: row.postDate,
    description: row.description,
    amountCents: row.amountCents,
    quote: null,
    transactionId: row.transactionId,
    contentHash: row.contentHash,
  };
}

/** Builds a BankStatement view so CLI summaries work for PDF card extracts too. */
export function cardStatementAsBank(card: CardStatement): BankStatement {
  const rows: BankRow[] = card.rows.map((r) => ({
    line: r.line,
    date: r.txnDate,
    txnDate: r.txnDate,
    postDate: r.postDate,
    description: r.description,
    amountCents: r.amountCents,
    balanceCents: null,
    quote: null,
    formulaLike: false,
    transactionId: r.transactionId,
    contentHash: r.contentHash,
  }));
  return {
    profile: card.profile,
    label: card.label,
    encoding: 'utf-8',
    headerLine: null,
    dateOrder: 'mdy',
    dateOrderAssumed: card.closingDate === null,
    assumptions: card.closingDate === null
      ? ['no statement closing date was found; yearless MM/DD rows need a closing date to land in the right year']
      : [],
    rows,
    skipped: card.skipped,
    skippedCount: card.skipped.length,
    errors: card.errors,
    errorCount: card.errors.length,
    checks: runChecks(rows),
  };
}

function cutoffNotes(split: TaxYearSplit<IntakeStatementRow> | null): string[] {
  return split === null ? [] : taxYearSplitNotes(split);
}

/**
 * Drops rows already ingested from another file, then keeps only the requested
 * tax year when one is given. Identity lists cover every parsed row so a later
 * overlapping file still sees them.
 */
export function prepareStatementRows(
  books: Books,
  rows: readonly IntakeStatementRow[],
  taxYear: number | undefined,
): PreparedRows {
  const seen = seenStatementIds(books);
  const deduped = dedupeStatementRows(rows, seen);
  const notes: string[] = [];
  if (deduped.duplicates.length > 0) {
    notes.push(
      `${String(deduped.duplicates.length)} row(s) already ingested from another statement `
      + '(same transaction_id or content hash); not proposed again',
    );
  }
  const split = taxYear === undefined ? null : splitRowsByTaxYear(deduped.kept, taxYear);
  const propose = split === null ? deduped.kept : split.inYear;
  notes.push(...cutoffNotes(split));
  return {
    propose,
    notes,
    transactionIds: rows.map((r) => r.transactionId),
    contentHashes: rows.map((r) => r.contentHash),
    split,
    duplicateCount: deduped.duplicates.length,
  };
}

/** JSON-safe extraction checks: identity lists plus the tax-year split counts. */
export function identityChecks(prepared: PreparedRows, extra: Json): Json {
  const split = prepared.split;
  return JSON.parse(JSON.stringify({
    ...(extra !== null && typeof extra === 'object' && !Array.isArray(extra) ? extra : {}),
    transactionIds: prepared.transactionIds,
    contentHashes: prepared.contentHashes,
    duplicateCount: prepared.duplicateCount,
    taxYear: split?.taxYear ?? null,
    inYearCount: split?.inYear.length ?? prepared.propose.length,
    priorYearCount: split?.priorYear.length ?? 0,
    laterYearCount: split?.laterYear.length ?? 0,
    priorYearCutoffCount: split?.priorYearCutoff.length ?? 0,
  })) as Json;
}

/** Proposes one unposted entry per kept row, citing source line and PDF page when known. */
export function proposeIntakeRows(
  books: Books,
  src: SourceDoc,
  rows: readonly IntakeStatementRow[],
  accounts: { readonly bank: string; readonly offset: string },
  by: string,
): { first: number; last: number } {
  const ids = rows.map((r) => books.propose({
    date: r.date,
    memo: r.description === '' ? '(no description)' : r.description,
    lines: [
      { account: accounts.bank, amountCents: r.amountCents },
      { account: accounts.offset, amountCents: -r.amountCents, memo: 'uncategorised; re-code before approving' },
    ],
    cites: [{
      source: src.displayNo,
      line: r.line,
      ...(r.page === null ? {} : { page: r.page }),
      ...(r.quote === null ? {} : { quote: r.quote }),
    }],
  }, by).id);
  return { first: ids[0] ?? 0, last: ids[ids.length - 1] ?? 0 };
}
