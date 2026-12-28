/**
 * Shared intake helpers: turn parsed statement rows into proposals, drop
 * cross-file duplicates, and apply a tax-year cutoff keyed by txn_date.
 */
import type { Books, SourceDoc } from '../core/books.ts';
import type { Json } from '../core/canonical.ts';
import type { AccountClass } from '../core/events.ts';
import { runChecks } from './bank-csv/checks.ts';
import type { BankRow, BankStatement } from './bank-csv/parse.ts';
import type { CardStatement, CardStatementRow } from './card-statement.ts';
import {
  detectCardSignConvention,
  ledgerAmountForIntakeAccount,
  cardProfileKeepsParsedSigns,
  type CardSignOption,
  type ResolvedCardSign,
} from './card-sign.ts';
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
  readonly typeText: string;
  readonly externalId: string | null;
}

/** Outcome of filtering parsed rows for proposals. */
export interface PreparedRows {
  readonly propose: readonly IntakeStatementRow[];
  readonly notes: readonly string[];
  readonly transactionIds: readonly string[];
  readonly contentHashes: readonly string[];
  readonly split: TaxYearSplit<IntakeStatementRow> | null;
  readonly duplicateCount: number;
  readonly dedupeKeys: readonly string[];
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
    typeText: row.typeText,
    externalId: row.externalId,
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
    typeText: '',
    externalId: row.issuerRef,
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
    typeText: '',
    externalId: r.issuerRef,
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
    realization: false,
  };
}

function cutoffNotes(split: TaxYearSplit<IntakeStatementRow> | null): string[] {
  return split === null ? [] : taxYearSplitNotes(split);
}

function extraObject(extra: Json): object {
  if (extra !== null && typeof extra === 'object' && !Array.isArray(extra)) return extra;
  return {};
}

function splitCounts(prepared: PreparedRows): {
  taxYear: number | null;
  inYearCount: number;
  priorYearCount: number;
  laterYearCount: number;
  priorYearCutoffCount: number;
} {
  const split = prepared.split;
  if (split === null) {
    return {
      taxYear: null,
      inYearCount: prepared.propose.length,
      priorYearCount: 0,
      laterYearCount: 0,
      priorYearCutoffCount: 0,
    };
  }
  return {
    taxYear: split.taxYear,
    inYearCount: split.inYear.length,
    priorYearCount: split.priorYear.length,
    laterYearCount: split.laterYear.length,
    priorYearCutoffCount: split.priorYearCutoff.length,
  };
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
  bankAccount?: string,
): PreparedRows {
  const seen = seenStatementIds(books, bankAccount);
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
    dedupeKeys: deduped.keys,
  };
}

/** JSON-safe extraction checks: identity lists plus the tax-year split counts. */
export function identityChecks(prepared: PreparedRows, extra: Json): Json {
  return JSON.parse(JSON.stringify({
    ...extraObject(extra),
    transactionIds: prepared.transactionIds,
    contentHashes: prepared.contentHashes,
    dedupeKeys: prepared.dedupeKeys,
    duplicateCount: prepared.duplicateCount,
    ...splitCounts(prepared),
  })) as Json;
}

/** Inputs for proposing kept statement rows. */
export interface ProposeIntakeInput {
  readonly books: Books;
  readonly src: SourceDoc;
  readonly rows: readonly IntakeStatementRow[];
  readonly accounts: { readonly bank: string; readonly offset: string };
  readonly by: string;
  readonly profile?: string;
  readonly cardSign?: CardSignOption;
}

/** Resolves the card-feed convention used when proposing liability rows. */
export function cardSignForProposal(
  rows: readonly IntakeStatementRow[],
  profile: string,
  override: CardSignOption = 'auto',
): ResolvedCardSign {
  if (cardProfileKeepsParsedSigns(profile, override)) return 'charge-negative';
  return detectCardSignConvention(rows, override);
}

function bankAccountClass(books: Books, number: string): AccountClass {
  return books.accounts().find((a) => a.number === number)?.class ?? 'A';
}

/** Proposes one unposted entry per kept row, citing source line and PDF page when known. */
export function proposeIntakeRows(input: ProposeIntakeInput): { first: number; last: number } {
  const accountClass = bankAccountClass(input.books, input.accounts.bank);
  const profile = input.profile ?? 'generic';
  const convention = cardSignForProposal(input.rows, profile, input.cardSign ?? 'auto');
  const ids = input.rows.map((r) => {
    const ledgerCents = ledgerAmountForIntakeAccount(r.amountCents, accountClass, profile, convention);
    return input.books.propose({
      date: r.date,
      memo: r.description === '' ? '(no description)' : r.description,
      lines: [
        { account: input.accounts.bank, amountCents: ledgerCents },
        { account: input.accounts.offset, amountCents: -ledgerCents, memo: 'uncategorised; re-code before approving' },
      ],
      cites: [{
        source: input.src.displayNo,
        line: r.line,
        ...(r.page === null ? {} : { page: r.page }),
        ...(r.quote === null ? {} : { quote: r.quote }),
      }],
    }, input.by).id;
  });
  return { first: ids[0] ?? 0, last: ids[ids.length - 1] ?? 0 };
}
