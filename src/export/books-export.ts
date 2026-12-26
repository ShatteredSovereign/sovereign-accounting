/**
 * Adapter that extracts clean, typed bookkeeping export datasets from an open Books instance.
 * Supports filtering posted entries by kind (e.g. adjusting entries only) and ISO date range.
 * Tax summaries are scoped to the requested tax year so prior-year entries cannot leak in.
 */
import type { Books, Proposal } from '../core/books.ts';
import type { EntryKind } from '../core/events.ts';
import { formatEntryNo } from '../core/refs.ts';
import type { TrialBalance } from '../core/reports.ts';
import type {
  ExportAccount,
  ExportDataset,
  ExportJournalEntry,
  ExportJournalLine,
  ExportTrialBalance,
  TaxSummaryEntity,
  TaxSummaryInput,
} from './types.ts';

const ISO_YEAR_LENGTH = 4;

/** Options controlling which posted entries and period are extracted from Books. */
export interface BooksExportExtractOptions {
  readonly kind?: EntryKind | 'all';
  readonly from?: string;
  readonly to?: string;
  readonly asOf?: string;
  readonly entity?: TaxSummaryEntity;
  readonly taxYear?: number;
  readonly currency?: string;
  readonly categoryMap?: Readonly<Record<string, string>>;
}

function buildAccountNameMap(accounts: readonly ExportAccount[]): Map<string, string> {
  const names = new Map<string, string>();
  for (const acct of accounts) {
    names.set(acct.number, acct.name);
  }
  return names;
}

function proposalToExportEntry(
  proposal: Proposal,
  accountNames: ReadonlyMap<string, string>,
): ExportJournalEntry {
  const entryNo = proposal.postedAs === null
    ? `P-${String(proposal.id)}`
    : formatEntryNo(proposal.postedAs);
  const lines: ExportJournalLine[] = proposal.entry.lines.map((line) => {
    const signed = BigInt(line.amountCents);
    const debitCents = signed > 0n ? signed : 0n;
    const creditCents = signed < 0n ? -signed : 0n;
    return {
      accountNumber: line.account,
      accountName: accountNames.get(line.account) ?? line.account,
      debitCents,
      creditCents,
      ...(line.memo === null ? {} : { memo: line.memo }),
    };
  });
  return {
    entryNo,
    date: proposal.entry.date,
    kind: proposal.entry.kind,
    memo: proposal.entry.memo,
    lines,
  };
}

function yearBounds(taxYear: number): { from: string; to: string } {
  const year = String(taxYear);
  return { from: `${year}-01-01`, to: `${year}-12-31` };
}

function resolveFilterBounds(options: BooksExportExtractOptions): { from?: string; to?: string } {
  if (options.from !== undefined || options.to !== undefined) {
    return {
      ...(options.from === undefined ? {} : { from: options.from }),
      ...(options.to === undefined ? {} : { to: options.to }),
    };
  }
  if (options.taxYear !== undefined) return yearBounds(options.taxYear);
  return {};
}

function matchesEntryFilter(
  proposal: Proposal,
  options: BooksExportExtractOptions,
  bounds: { from?: string; to?: string },
): boolean {
  const wantedKind = options.kind ?? 'all';
  if (wantedKind !== 'all' && proposal.entry.kind !== wantedKind) return false;
  if (bounds.from !== undefined && proposal.entry.date < bounds.from) return false;
  if (bounds.to !== undefined && proposal.entry.date > bounds.to) return false;
  return true;
}

function fallbackTaxYear(entries: readonly ExportJournalEntry[], options: BooksExportExtractOptions): number {
  const raw = options.asOf?.slice(0, ISO_YEAR_LENGTH)
    ?? entries[0]?.date.slice(0, ISO_YEAR_LENGTH)
    ?? String(new Date().getUTCFullYear());
  return Number(raw);
}

function inferTaxPeriod(
  entries: readonly ExportJournalEntry[],
  options: BooksExportExtractOptions,
): { taxYear: number; periodStart: string; periodEnd: string } {
  const taxYear = options.taxYear ?? fallbackTaxYear(entries, options);
  const year = yearBounds(taxYear);
  const periodStart = options.from ?? year.from;
  const periodEnd = options.to ?? options.asOf ?? year.to;
  return { taxYear, periodStart, periodEnd };
}

function toExportTrialBalance(tbRaw: TrialBalance): ExportTrialBalance {
  return {
    asOf: tbRaw.asOf,
    rows: tbRaw.rows.map((r) => ({
      accountNumber: r.account,
      accountName: r.name,
      class: r.class,
      normal: r.normal,
      debitCents: r.debitCents,
      creditCents: r.creditCents,
      balanceCents: r.balanceCents,
    })),
    totalDebitCents: tbRaw.totalDebitCents,
    totalCreditCents: tbRaw.totalCreditCents,
    balanced: tbRaw.balanced,
  };
}

/**
 * Extracts accounts, posted journal entries, trial balance, and TaxSummaryInput
 * from an open Books instance for use with exportBookkeeping().
 */
export function extractBooksExportDataset(
  books: Books,
  options: BooksExportExtractOptions = {},
): ExportDataset {
  const accounts: ExportAccount[] = books.accounts().map((a) => ({
    number: a.number,
    name: a.name,
    class: a.class,
    normal: a.normal,
  }));
  const accountNames = buildAccountNameMap(accounts);
  const bounds = resolveFilterBounds(options);
  const posted = books.proposals('posted')
    .filter((p) => matchesEntryFilter(p, options, bounds))
    .sort((a, b) => (a.postedAs ?? a.id) - (b.postedAs ?? b.id));
  const entries = posted.map((p) => proposalToExportEntry(p, accountNames));

  const trialBalance = toExportTrialBalance(books.trialBalance(options.asOf === undefined ? {} : { asOf: options.asOf }));

  const { taxYear, periodStart, periodEnd } = inferTaxPeriod(entries, options);
  const periodEntries = entries.filter((e) => e.date >= periodStart && e.date <= periodEnd);
  const adjustingEntries = periodEntries.filter((e) => e.kind === 'adjusting');
  const taxSummary: TaxSummaryInput = {
    entity: options.entity ?? { name: books.status().name },
    taxYear,
    periodStart,
    periodEnd,
    ...(options.currency === undefined ? {} : { currency: options.currency }),
    ...(options.categoryMap === undefined ? {} : { categoryMap: options.categoryMap }),
    trialBalance: toExportTrialBalance(books.periodTrialBalance({ from: periodStart, to: periodEnd })),
    adjustingEntries,
  };

  return { accounts, entries, trialBalance, taxSummary };
}
