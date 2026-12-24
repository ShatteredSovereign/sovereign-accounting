/**
 * QuickBooks Online (CSV) exporters for Adjusting Journal Entries,
 * Chart of Accounts, and Trial Balance.
 */
import type { AccountClass } from '../core/events.ts';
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

const QBO_AJE_HEADER = 'JournalNo,JournalDate,AccountName,Debits,Credits,Description,Name';
const QBO_COA_HEADER = 'AccountNumber,AccountName,AccountType,DetailType,NormalSide';
const QBO_TB_HEADER = 'AccountNumber,AccountName,AccountClass,Debits,Credits,NetBalance';

const QBO_ACCOUNT_TYPE: Readonly<Record<AccountClass, { type: string; detail: string }>> = {
  A: { type: 'Other Current Assets', detail: 'Other Current Assets' },
  L: { type: 'Other Current Liabilities', detail: 'Other Current Liabilities' },
  E: { type: 'Equity', detail: 'Owner Equity' },
  R: { type: 'Income', detail: 'Service/Fee Income' },
  X: { type: 'Expenses', detail: 'Other Business Expenses' },
};

function formatQboAjeLine(entry: ExportJournalEntry, line: ExportJournalEntry['lines'][number]): string {
  const debit = line.debitCents > 0n ? formatCentsDecimal(line.debitCents) : '';
  const credit = line.creditCents > 0n ? formatCentsDecimal(line.creditCents) : '';
  return formatCsvRow([
    escapeCsvCell(entry.entryNo),
    escapeCsvCell(entry.date),
    escapeCsvCell(line.accountName),
    escapeCsvCell(debit, true),
    escapeCsvCell(credit, true),
    escapeCsvCell(line.memo ?? entry.memo),
    escapeCsvCell(line.entityName ?? ''),
  ]);
}

/** Exports balanced Adjusting Journal Entries in QuickBooks Online CSV format. */
export function exportQboCsvAje(
  entries: readonly ExportJournalEntry[],
  maxImbalanceCents = 0n,
): ExportOutput {
  const rows: string[] = [QBO_AJE_HEADER];
  let totalDebitCents = 0n;
  let totalCreditCents = 0n;
  for (const entry of entries) {
    const totals = validateBalancedEntry(entry, maxImbalanceCents);
    totalDebitCents += totals.debitCents;
    totalCreditCents += totals.creditCents;
    for (const line of entry.lines) rows.push(formatQboAjeLine(entry, line));
  }
  return {
    format: 'qbo-csv',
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

/** Exports a Chart of Accounts in QuickBooks Online CSV format. */
export function exportQboCsvCoa(accounts: readonly ExportAccount[]): ExportOutput {
  assertSafeObjectKeys(accounts, 'accounts');
  const rows: string[] = [QBO_COA_HEADER];
  for (const account of accounts) {
    const defaults = QBO_ACCOUNT_TYPE[account.class];
    rows.push(
      formatCsvRow([
        escapeCsvCell(account.number),
        escapeCsvCell(account.name),
        escapeCsvCell(account.qboType ?? defaults.type),
        escapeCsvCell(account.qboDetailType ?? defaults.detail),
        escapeCsvCell(account.normal),
      ]),
    );
  }
  return {
    format: 'qbo-csv',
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

/** Exports a balanced Trial Balance in QuickBooks Online CSV format. */
export function exportQboCsvTb(
  tb: ExportTrialBalance,
  maxImbalanceCents = 0n,
): ExportOutput {
  const totals = validateTrialBalance(tb, maxImbalanceCents);
  const rows: string[] = [QBO_TB_HEADER];
  for (const row of tb.rows) {
    rows.push(
      formatCsvRow([
        escapeCsvCell(row.accountNumber),
        escapeCsvCell(row.accountName),
        escapeCsvCell(row.class),
        escapeCsvCell(formatCentsDecimal(row.debitCents), true),
        escapeCsvCell(formatCentsDecimal(row.creditCents), true),
        escapeCsvCell(formatCentsDecimal(row.balanceCents), true),
      ]),
    );
  }
  return {
    format: 'qbo-csv',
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
