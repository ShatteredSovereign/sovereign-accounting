/**
 * QuickBooks Desktop (.iif) exporters for Adjusting Journal Entries (TRNS/SPL/ENDTRNS),
 * Chart of Accounts (ACCNT), and Trial Balance (TRIALBAL). Enforces debit=credit balance
 * and strict tab/newline escaping.
 */
import type { AccountClass } from '../core/events.ts';
import {
  assertSafeObjectKeys,
  escapeIifField,
  formatCentsDecimal,
  formatIifDate,
  validateBalancedEntry,
  validateTrialBalance,
} from './sanitize.ts';
import type { ExportAccount, ExportJournalEntry, ExportOutput, ExportTrialBalance } from './types.ts';

const IIF_MIME = 'text/plain; charset=utf-8';
const IIF_EXT = '.iif';

const TRNS_HEADER = '!TRNS\tTRNSTYPE\tDATE\tACCNT\tNAME\tAMOUNT\tDOCNUM\tMEMO';
const SPL_HEADER = '!SPL\tTRNSTYPE\tDATE\tACCNT\tNAME\tAMOUNT\tDOCNUM\tMEMO';
const ENDTRNS_HEADER = '!ENDTRNS';
const ACCNT_HEADER = '!ACCNT\tNAME\tACCNTTYPE\tACCNUM\tDESC';
const TB_HEADER = '!TRIALBAL\tACCNUM\tACCNT\tACCNTTYPE\tDEBIT\tCREDIT';

const DEFAULT_IIF_ACCOUNT_TYPE: Readonly<Record<AccountClass, string>> = {
  A: 'OCASSET',
  L: 'OCLIAB',
  E: 'EQUITY',
  R: 'INC',
  X: 'EXP',
};

function formatIifJournalBlock(entry: ExportJournalEntry): string[] {
  const iifDate = formatIifDate(entry.date);
  const docNum = escapeIifField(entry.entryNo);
  const lines: string[] = [];
  for (let i = 0; i < entry.lines.length; i += 1) {
    const line = entry.lines[i];
    if (line === undefined) continue;
    const rowTag = i === 0 ? 'TRNS' : 'SPL';
    const signedCents = line.debitCents - line.creditCents;
    const amount = escapeIifField(formatCentsDecimal(signedCents), true);
    const memo = escapeIifField(line.memo ?? entry.memo);
    const fields = [
      rowTag,
      'GENERAL JOURNAL',
      iifDate,
      escapeIifField(line.accountName),
      escapeIifField(line.entityName ?? ''),
      amount,
      docNum,
      memo,
    ];
    lines.push(fields.join('\t'));
  }
  lines.push('ENDTRNS');
  return lines;
}

/**
 * Exports balanced Adjusting Journal Entries as a QuickBooks Desktop .iif file
 * using TRNS / SPL / ENDTRNS blocks.
 */
export function exportQbdIifAje(
  entries: readonly ExportJournalEntry[],
  maxImbalanceCents = 0n,
): ExportOutput {
  const rows: string[] = [TRNS_HEADER, SPL_HEADER, ENDTRNS_HEADER];
  let totalDebitCents = 0n;
  let totalCreditCents = 0n;
  for (const entry of entries) {
    const totals = validateBalancedEntry(entry, maxImbalanceCents);
    totalDebitCents += totals.debitCents;
    totalCreditCents += totals.creditCents;
    rows.push(...formatIifJournalBlock(entry));
  }
  return {
    format: 'qbd-iif',
    type: 'aje',
    mimeType: IIF_MIME,
    extension: IIF_EXT,
    content: `${rows.join('\n')}\n`,
    recordCount: entries.length,
    balanced: totalDebitCents === totalCreditCents,
    totalDebitCents,
    totalCreditCents,
  };
}

/** Exports a Chart of Accounts as a QuickBooks Desktop .iif ACCNT table. */
export function exportQbdIifCoa(accounts: readonly ExportAccount[]): ExportOutput {
  assertSafeObjectKeys(accounts, 'accounts');
  const rows: string[] = [ACCNT_HEADER];
  for (const account of accounts) {
    const accntType = account.iifType ?? DEFAULT_IIF_ACCOUNT_TYPE[account.class];
    const fields = [
      'ACCNT',
      escapeIifField(account.name),
      escapeIifField(accntType),
      escapeIifField(account.number),
      escapeIifField(account.description ?? ''),
    ];
    rows.push(fields.join('\t'));
  }
  return {
    format: 'qbd-iif',
    type: 'coa',
    mimeType: IIF_MIME,
    extension: IIF_EXT,
    content: `${rows.join('\n')}\n`,
    recordCount: accounts.length,
    balanced: true,
    totalDebitCents: 0n,
    totalCreditCents: 0n,
  };
}

/** Exports a balanced Trial Balance as a QuickBooks Desktop .iif TRIALBAL table. */
export function exportQbdIifTb(
  tb: ExportTrialBalance,
  maxImbalanceCents = 0n,
): ExportOutput {
  const totals = validateTrialBalance(tb, maxImbalanceCents);
  const rows: string[] = [TB_HEADER];
  for (const row of tb.rows) {
    const accntType = DEFAULT_IIF_ACCOUNT_TYPE[row.class];
    rows.push([
      'TRIALBAL',
      escapeIifField(row.accountNumber),
      escapeIifField(row.accountName),
      escapeIifField(accntType),
      escapeIifField(formatCentsDecimal(row.debitCents), true),
      escapeIifField(formatCentsDecimal(row.creditCents), true),
    ].join('\t'));
  }
  return {
    format: 'qbd-iif',
    type: 'tb',
    mimeType: IIF_MIME,
    extension: IIF_EXT,
    content: `${rows.join('\n')}\n`,
    recordCount: tb.rows.length,
    balanced: totals.debitCents === totals.creditCents,
    totalDebitCents: totals.debitCents,
    totalCreditCents: totals.creditCents,
  };
}
