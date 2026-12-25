/**
 * FreshBooks CSV exporter for Journal Entries (AJE), Chart of Accounts (COA),
 * and Trial Balance (TB). All text cells pass FM-016 formula neutralization; all amounts
 * are formatted from exact bigint cents (FM-023).
 */
import type { AccountClass } from '../core/events.ts';
import {
  assertSafeObjectKeys,
  escapeCsvCell,
  formatCentsDecimal,
  validateBalancedEntry,
  validateTrialBalance,
} from './sanitize.ts';
import {
  MAX_PENNY_TOLERANCE_CENTS,
  type ExportAccount,
  type ExportJournalEntry,
  type ExportOutput,
  type ExportTrialBalance,
} from './types.ts';

const CSV_MIME = 'text/csv; charset=utf-8';
const CSV_EXT = 'csv';

const FB_AJE_HEADER = 'Date,Entry Number,Account Number,Account Name,Description,Debit,Credit,Reference';
const FB_COA_HEADER = 'Account Number,Account Name,Category,Normal Balance,Description';
const FB_TB_HEADER = 'Account Number,Account Name,Category,Debit,Credit,Net Balance';

const FB_CATEGORY_MAP: ReadonlyMap<AccountClass, string> = new Map([
  ['A', 'Assets'],
  ['L', 'Liabilities'],
  ['E', 'Equity'],
  ['R', 'Income'],
  ['X', 'Expenses'],
]);

function formatCsvRow(cells: readonly string[]): string {
  return cells.join(',');
}

function fbCategoryFor(cls: AccountClass): string {
  return FB_CATEGORY_MAP.get(cls) ?? 'Assets';
}

/** Exports balanced journal entries in FreshBooks CSV format. */
function formatFreshbooksLine(entry: ExportJournalEntry, line: ExportJournalEntry['lines'][number]): string {
  const debit = line.debitCents > 0n ? escapeCsvCell(formatCentsDecimal(line.debitCents), true) : '';
  const credit = line.creditCents > 0n ? escapeCsvCell(formatCentsDecimal(line.creditCents), true) : '';
  return formatCsvRow([
    escapeCsvCell(entry.date),
    escapeCsvCell(entry.entryNo),
    escapeCsvCell(line.accountNumber),
    escapeCsvCell(line.accountName),
    escapeCsvCell(line.memo ?? entry.memo),
    debit,
    credit,
    escapeCsvCell(entry.entryNo),
  ]);
}

/** Exports balanced journal entries in FreshBooks CSV format. */
export function exportFreshbooksCsvAje(
  entries: readonly ExportJournalEntry[],
  maxImbalanceCents: bigint = MAX_PENNY_TOLERANCE_CENTS,
): ExportOutput {
  assertSafeObjectKeys(entries, 'entries');
  const rows: string[] = [FB_AJE_HEADER];
  let totalDebitCents = 0n;
  let totalCreditCents = 0n;
  for (const entry of entries) {
    const totals = validateBalancedEntry(entry, maxImbalanceCents);
    totalDebitCents += totals.debitCents;
    totalCreditCents += totals.creditCents;
    for (const line of entry.lines) rows.push(formatFreshbooksLine(entry, line));
  }
  return {
    format: 'freshbooks-csv',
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

/** Exports a Chart of Accounts in FreshBooks CSV format. */
export function exportFreshbooksCsvCoa(accounts: readonly ExportAccount[]): ExportOutput {
  assertSafeObjectKeys(accounts, 'accounts');
  const rows: string[] = [FB_COA_HEADER];
  for (const account of accounts) {
    rows.push(
      formatCsvRow([
        escapeCsvCell(account.number),
        escapeCsvCell(account.name),
        escapeCsvCell(fbCategoryFor(account.class)),
        escapeCsvCell(account.normal === 'D' ? 'Debit' : 'Credit'),
        escapeCsvCell(account.description ?? ''),
      ]),
    );
  }
  return {
    format: 'freshbooks-csv',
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

/** Exports a balanced Trial Balance in FreshBooks CSV format. */
export function exportFreshbooksCsvTb(
  tb: ExportTrialBalance,
  maxImbalanceCents: bigint = MAX_PENNY_TOLERANCE_CENTS,
): ExportOutput {
  assertSafeObjectKeys(tb, 'trialBalance');
  const totals = validateTrialBalance(tb, maxImbalanceCents);
  const rows: string[] = [FB_TB_HEADER];
  for (const row of tb.rows) {
    rows.push(
      formatCsvRow([
        escapeCsvCell(row.accountNumber),
        escapeCsvCell(row.accountName),
        escapeCsvCell(fbCategoryFor(row.class)),
        escapeCsvCell(formatCentsDecimal(row.debitCents), true),
        escapeCsvCell(formatCentsDecimal(row.creditCents), true),
        escapeCsvCell(formatCentsDecimal(row.balanceCents), true),
      ]),
    );
  }
  return {
    format: 'freshbooks-csv',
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
