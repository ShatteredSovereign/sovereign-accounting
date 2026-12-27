/**
 * Xero (CSV) exporters for Manual Journals (Adjusting Journal Entries),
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
import type { ExportAccount, ExportJournalEntry, ExportOutput, ExportTrialBalance } from './types.ts';

const CSV_MIME = 'text/csv; charset=utf-8';
const CSV_EXT = '.csv';

const XERO_AJE_HEADER =
  '*Narration,*Date,Description,*AccountCode,*TaxRate,*Amount,TrackingName1,TrackingOption1';
const XERO_COA_HEADER = '*Code,*Name,*Type,*Tax Code,Description';
const XERO_TB_HEADER = '*AccountCode,*Account,Debit,Credit';
const DEFAULT_XERO_TAX_RATE = 'Tax Exempt (0%)';

const XERO_ACCOUNT_TYPE: Readonly<Record<AccountClass, string>> = {
  A: 'CURRENT',
  L: 'CURRLIAB',
  E: 'EQUITY',
  R: 'REVENUE',
  X: 'EXPENSE',
};

/**
 * Exports balanced Adjusting Journal Entries in Xero Manual Journals CSV format.
 * Signed *Amount is debit-positive, credit-negative, summing to 0.00 per journal.
 */
export function exportXeroCsvAje(
  entries: readonly ExportJournalEntry[],
  maxImbalanceCents = 0n,
): ExportOutput {
  const rows: string[] = [XERO_AJE_HEADER];
  let totalDebitCents = 0n;
  let totalCreditCents = 0n;
  for (const entry of entries) {
    const totals = validateBalancedEntry(entry, maxImbalanceCents);
    totalDebitCents += totals.debitCents;
    totalCreditCents += totals.creditCents;
    const narration = `${entry.entryNo}: ${entry.memo}`;
    for (const line of entry.lines) {
      const signedCents = line.debitCents - line.creditCents;
      rows.push(
        formatCsvRow([
          escapeCsvCell(narration),
          escapeCsvCell(entry.date),
          escapeCsvCell(line.memo ?? entry.memo),
          escapeCsvCell(line.accountNumber),
          escapeCsvCell(line.taxRate ?? DEFAULT_XERO_TAX_RATE),
          escapeCsvCell(formatCentsDecimal(signedCents), true),
          escapeCsvCell(line.trackingName ?? ''),
          escapeCsvCell(line.trackingOption ?? ''),
        ]),
      );
    }
  }
  return {
    format: 'xero-csv',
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

/** Exports a Chart of Accounts in Xero COA CSV format. */
export function exportXeroCsvCoa(accounts: readonly ExportAccount[]): ExportOutput {
  assertSafeObjectKeys(accounts, 'accounts');
  const rows: string[] = [XERO_COA_HEADER];
  for (const account of accounts) {
    rows.push(
      formatCsvRow([
        escapeCsvCell(account.number),
        escapeCsvCell(account.name),
        escapeCsvCell(account.xeroType ?? XERO_ACCOUNT_TYPE[account.class]),
        escapeCsvCell(account.xeroTaxCode ?? DEFAULT_XERO_TAX_RATE),
        escapeCsvCell(account.description ?? ''),
      ]),
    );
  }
  return {
    format: 'xero-csv',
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

/** Exports a balanced Trial Balance in Xero CSV format. */
export function exportXeroCsvTb(
  tb: ExportTrialBalance,
  maxImbalanceCents = 0n,
): ExportOutput {
  const totals = validateTrialBalance(tb, maxImbalanceCents);
  const rows: string[] = [XERO_TB_HEADER];
  for (const row of tb.rows) {
    rows.push(
      formatCsvRow([
        escapeCsvCell(row.accountNumber),
        escapeCsvCell(row.accountName),
        escapeCsvCell(formatCentsDecimal(row.debitCents), true),
        escapeCsvCell(formatCentsDecimal(row.creditCents), true),
      ]),
    );
  }
  return {
    format: 'xero-csv',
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
