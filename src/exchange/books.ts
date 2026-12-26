/**
 * Adapter from an open `Books` ledger to the portable exchange input shape, so the CLI can export
 * a client's posted books without the exchange core depending on SQLite.
 */
import type { Books } from '../core/books.ts';
import type { ExchangeAccountInput, ExchangeJournalEntryInput } from './types.ts';

/** Posted books in portable exchange input form. */
export interface BooksExchangeInput {
  readonly entityName: string;
  readonly accounts: readonly ExchangeAccountInput[];
  readonly journalEntries: readonly ExchangeJournalEntryInput[];
}

interface Grouped {
  date: string;
  memo: string;
  lines: { account: string; amountCents: bigint }[];
}

function groupLedger(books: Books): Map<number, Grouped> {
  const grouped = new Map<number, Grouped>();
  for (const account of books.generalLedger()) {
    for (const line of account.lines) {
      const g = grouped.get(line.entry) ?? { date: line.date, memo: line.memo, lines: [] };
      g.lines.push({ account: account.account, amountCents: line.amountCents });
      grouped.set(line.entry, g);
    }
  }
  return grouped;
}

/** Reads the chart of accounts and posted journal entries of `books` into exchange inputs. */
export function booksToExchangeInput(books: Books): BooksExchangeInput {
  const accounts = books.accounts().map((a) => ({ number: a.number, name: a.name, class: a.class, normal: a.normal }));
  const grouped = groupLedger(books);
  const journalEntries = [...grouped.keys()].sort((a, b) => a - b).map((n) => {
    const g = grouped.get(n) as Grouped;
    return { id: `je-${n}`, date: g.date, memo: g.memo === '' ? `Journal entry ${n}` : g.memo, lines: g.lines };
  });
  return { entityName: books.status().name, accounts, journalEntries };
}
