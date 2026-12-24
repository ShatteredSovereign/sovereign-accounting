/**
 * Generic Balanced GL CSV exporters for Adjusting Journal Entries,
 * Chart of Accounts, and Trial Balance with deterministic ISO dates and tie-out checks.
 */
import {
  assertSafeObjectKeys,
  escapeCsvCell,
  formatCentsDecimal,
  formatCsvRow,
  validateBalancedEntry,
  validateTrialBalance,
} from './sanitize.ts';
import type {
  ExportAccount,
  ExportJournalEntry,
  ExportOutput,
  ExportTrialBalance,
} from './types.ts';

const CSV_MIME = 'text/csv; charset=utf-8';
const CSV_EXT = '.csv';

const GENERIC_AJE_HEADER =
  'EntryNo,Date,Kind,AccountNumber,AccountName,Debit,Credit,SignedAmount,Memo,LineMemo';
const GENERIC_COA_HEADER = 'AccountNumber,AccountName,AccountClass,NormalSide,TaxCategory,Description';
const GENERIC_TB_HEADER =
  'AsOf,AccountNumber,AccountName,AccountClass,NormalSide,Debit,Credit,SignedBalance';

/** Exports balanced journal entries in universal Generic Balanced GL CSV format. */
export function exportGenericCsvAje(
  entries: readonly ExportJournalEntry[],
  maxImbalanceCents = 0n,
): ExportOutput {
  const rows: string[] = [GENERIC_AJE_HEADER];
  let totalDebitCents = 0n;
  let totalCreditCents = 0n;
  for (const entry of entries) {
    const totals = validateBalancedEntry(entry, maxImbalanceCents);
    totalDebitCents += totals.debitCents;
    totalCreditCents += totals.creditCents;
    for (const line of entry.lines) {
      const signedCents = line.debitCents - line.creditCents;
      rows.push(
        formatCsvRow([
          escapeCsvCell(entry.entryNo),
          escapeCsvCell(entry.date),
          escapeCsvCell(entry.kind),
          escapeCsvCell(line.accountNumber),
          escapeCsvCell(line.accountName),
          escapeCsvCell(formatCentsDecimal(line.debitCents), true),
          escapeCsvCell(formatCentsDecimal(line.creditCents), true),
          escapeCsvCell(formatCentsDecimal(signedCents), true),
          escapeCsvCell(entry.memo),
          escapeCsvCell(line.memo ?? ''),
        ]),
      );
    }
  }
  return {
    format: 'generic-csv',
    type: 'aje',
    mimeType: CSV_MIME,
    extension: CSV_EXT,
    content: `${rows.join('\n')}\n`,
    recordCount: entries.length,
    balanced: totalDebitCents === totalCreditCents,
    totalDebitCents,
    totalCreditCents,
  };
}

/** Exports a Chart of Accounts in Generic Balanced GL CSV format. */
export function exportGenericCsvCoa(accounts: readonly ExportAccount[]): ExportOutput {
  assertSafeObjectKeys(accounts, 'accounts');
  const rows: string[] = [GENERIC_COA_HEADER];
  for (const account of accounts) {
    rows.push(
      formatCsvRow([
        escapeCsvCell(account.number),
        escapeCsvCell(account.name),
        escapeCsvCell(account.class),
        escapeCsvCell(account.normal),
        escapeCsvCell(account.taxCategory ?? ''),
        escapeCsvCell(account.description ?? ''),
      ]),
    );
  }
  return {
    format: 'generic-csv',
    type: 'coa',
    mimeType: CSV_MIME,
    extension: CSV_EXT,
    content: `${rows.join('\n')}\n`,
    recordCount: accounts.length,
    balanced: true,
    totalDebitCents: 0n,
    totalCreditCents: 0n,
  };
}

/** Exports a balanced Trial Balance in Generic Balanced GL CSV format. */
export function exportGenericCsvTb(
  tb: ExportTrialBalance,
  maxImbalanceCents = 0n,
): ExportOutput {
  const totals = validateTrialBalance(tb, maxImbalanceCents);
  const rows: string[] = [GENERIC_TB_HEADER];
  const asOf = tb.asOf ?? '';
  for (const row of tb.rows) {
    rows.push(
      formatCsvRow([
        escapeCsvCell(asOf),
        escapeCsvCell(row.accountNumber),
        escapeCsvCell(row.accountName),
        escapeCsvCell(row.class),
        escapeCsvCell(row.normal),
        escapeCsvCell(formatCentsDecimal(row.debitCents), true),
        escapeCsvCell(formatCentsDecimal(row.creditCents), true),
        escapeCsvCell(formatCentsDecimal(row.balanceCents), true),
      ]),
    );
  }
  return {
    format: 'generic-csv',
    type: 'tb',
    mimeType: CSV_MIME,
    extension: CSV_EXT,
    content: `${rows.join('\n')}\n`,
    recordCount: tb.rows.length,
    balanced: totals.debitCents === totals.creditCents,
    totalDebitCents: totals.debitCents,
    totalCreditCents: totals.creditCents,
  };
}
