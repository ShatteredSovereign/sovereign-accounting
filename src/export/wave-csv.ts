/**
 * Wave Accounting CSV exporter for Journal Transactions (AJE), Chart of Accounts (COA),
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
  DEFAULT_CURRENCY,
  MAX_PENNY_TOLERANCE_CENTS,
  type ExportAccount,
  type ExportJournalEntry,
  type ExportOutput,
  type ExportTrialBalance,
} from './types.ts';

const CSV_MIME = 'text/csv; charset=utf-8';
const CSV_EXT = 'csv';

const WAVE_AJE_HEADER = 'Date,Description,Account,Debit,Credit,Memo';
const WAVE_COA_HEADER = 'Account ID,Account Name,Account Type,Account Subtype,Currency,Description';
const WAVE_TB_HEADER = 'Account ID,Account Name,Account Type,Debit,Credit,Net Balance';

const WAVE_TYPE_MAP: ReadonlyMap<AccountClass, { readonly type: string; readonly subtype: string }> =
  new Map([
    ['A', { type: 'Asset', subtype: 'Cash and Bank' }],
    ['L', { type: 'Liability', subtype: 'Current Liability' }],
    ['E', { type: 'Equity', subtype: 'Owner Equity' }],
    ['R', { type: 'Income', subtype: 'Operating Income' }],
    ['X', { type: 'Expense', subtype: 'Operating Expense' }],
  ]);

function formatCsvRow(cells: readonly string[]): string {
  return cells.join(',');
}

function waveTypeFor(cls: AccountClass): { readonly type: string; readonly subtype: string } {
  return WAVE_TYPE_MAP.get(cls) ?? { type: 'Asset', subtype: 'Other' };
}

/** Exports balanced journal entries in Wave Accounting CSV format. */
function formatWaveLine(entry: ExportJournalEntry, line: ExportJournalEntry['lines'][number]): string {
  const debit = line.debitCents > 0n ? escapeCsvCell(formatCentsDecimal(line.debitCents), true) : '';
  const credit = line.creditCents > 0n ? escapeCsvCell(formatCentsDecimal(line.creditCents), true) : '';
  return formatCsvRow([
    escapeCsvCell(entry.date),
    escapeCsvCell(`${entry.entryNo}: ${entry.memo}`),
    escapeCsvCell(`${line.accountNumber} ${line.accountName}`),
    debit,
    credit,
    escapeCsvCell(line.memo ?? ''),
  ]);
}

/** Exports balanced journal entries in Wave Accounting CSV format. */
export function exportWaveCsvAje(
  entries: readonly ExportJournalEntry[],
  maxImbalanceCents: bigint = MAX_PENNY_TOLERANCE_CENTS,
): ExportOutput {
  assertSafeObjectKeys(entries, 'entries');
  const rows: string[] = [WAVE_AJE_HEADER];
  let totalDebitCents = 0n;
  let totalCreditCents = 0n;
  for (const entry of entries) {
    const totals = validateBalancedEntry(entry, maxImbalanceCents);
    totalDebitCents += totals.debitCents;
    totalCreditCents += totals.creditCents;
    for (const line of entry.lines) rows.push(formatWaveLine(entry, line));
  }
  return {
    format: 'wave-csv',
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

/** Exports a Chart of Accounts in Wave Accounting CSV format. */
export function exportWaveCsvCoa(accounts: readonly ExportAccount[]): ExportOutput {
  assertSafeObjectKeys(accounts, 'accounts');
  const rows: string[] = [WAVE_COA_HEADER];
  for (const account of accounts) {
    const mapped = waveTypeFor(account.class);
    rows.push(
      formatCsvRow([
        escapeCsvCell(account.number),
        escapeCsvCell(account.name),
        escapeCsvCell(mapped.type),
        escapeCsvCell(mapped.subtype),
        escapeCsvCell(DEFAULT_CURRENCY),
        escapeCsvCell(account.description ?? ''),
      ]),
    );
  }
  return {
    format: 'wave-csv',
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

/** Exports a balanced Trial Balance in Wave Accounting CSV format. */
export function exportWaveCsvTb(
  tb: ExportTrialBalance,
  maxImbalanceCents: bigint = MAX_PENNY_TOLERANCE_CENTS,
): ExportOutput {
  assertSafeObjectKeys(tb, 'trialBalance');
  const totals = validateTrialBalance(tb, maxImbalanceCents);
  const rows: string[] = [WAVE_TB_HEADER];
  for (const row of tb.rows) {
    rows.push(
      formatCsvRow([
        escapeCsvCell(row.accountNumber),
        escapeCsvCell(row.accountName),
        escapeCsvCell(waveTypeFor(row.class).type),
        escapeCsvCell(formatCentsDecimal(row.debitCents), true),
        escapeCsvCell(formatCentsDecimal(row.creditCents), true),
        escapeCsvCell(formatCentsDecimal(row.balanceCents), true),
      ]),
    );
  }
  return {
    format: 'wave-csv',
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
