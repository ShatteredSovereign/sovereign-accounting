/**
 * Cleanly named individual report CSV builders for Engagement Binder Export (FM-016).
 */
import { formatCentsDecimal, neutralizeFormulaCell } from '../export/sanitize.ts';
import type { BinderReportBundle } from './types.ts';

function csvCell(value: string): string {
  const safe = neutralizeFormulaCell(value);
  if (/[",\r\n]/.test(safe)) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}

function csvLine(cells: readonly string[]): string {
  return cells.map(csvCell).join(',');
}

/** Builds Trial Balance CSV content. */
export function buildTrialBalanceCsv(bundle: BinderReportBundle): string {
  const lines = [csvLine(['Account', 'Name', 'Class', 'Debit', 'Credit', 'Net'])];
  for (const r of bundle.tb.rows) {
    lines.push(
      csvLine([
        r.account,
        r.name,
        r.class,
        formatCentsDecimal(r.debitCents),
        formatCentsDecimal(r.creditCents),
        formatCentsDecimal(r.balanceCents),
      ]),
    );
  }
  return `${lines.join('\n')}\n`;
}

/** Builds Balance Sheet CSV content. */
export function buildBalanceSheetCsv(bundle: BinderReportBundle): string {
  const lines = [csvLine(['Section', 'Account', 'Name', 'Balance'])];
  for (const l of bundle.bs.assets) lines.push(csvLine(['Assets', l.account, l.name, formatCentsDecimal(l.amountCents)]));
  for (const l of bundle.bs.liabilities) lines.push(csvLine(['Liabilities', l.account, l.name, formatCentsDecimal(l.amountCents)]));
  for (const l of bundle.bs.equity) lines.push(csvLine(['Equity', l.account, l.name, formatCentsDecimal(l.amountCents)]));
  lines.push(csvLine(['Equity', '', 'Current Net Income', formatCentsDecimal(bundle.bs.currentNetIncomeCents)]));
  return `${lines.join('\n')}\n`;
}

/** Builds Income Statement CSV content. */
export function buildIncomeStatementCsv(bundle: BinderReportBundle): string {
  const lines = [csvLine(['Section', 'Account', 'Name', 'Amount'])];
  for (const l of bundle.pnl.revenue) lines.push(csvLine(['Revenue', l.account, l.name, formatCentsDecimal(l.amountCents)]));
  for (const l of bundle.pnl.expenses) lines.push(csvLine(['Expenses', l.account, l.name, formatCentsDecimal(l.amountCents)]));
  lines.push(csvLine(['Summary', '', 'Net Income', formatCentsDecimal(bundle.pnl.netIncomeCents)]));
  return `${lines.join('\n')}\n`;
}

function glCsvRow(acct: BinderReportBundle['gl'][number], line: BinderReportBundle['gl'][number]['lines'][number]): string {
  const debit = line.amountCents > 0n ? formatCentsDecimal(line.amountCents) : '0.00';
  const credit = line.amountCents < 0n ? formatCentsDecimal(-line.amountCents) : '0.00';
  return csvLine([acct.account, acct.name, line.date, String(line.entry), line.memo, debit, credit, formatCentsDecimal(line.balanceCents)]);
}

/** Builds General Ledger CSV content. */
export function buildGeneralLedgerCsv(bundle: BinderReportBundle): string {
  const header = csvLine(['Account', 'Name', 'Date', 'Entry', 'Memo', 'Debit', 'Credit', 'RunningBalance']);
  const rows = bundle.gl.flatMap((acct) => acct.lines.map((line) => glCsvRow(acct, line)));
  return `${[header, ...rows].join('\n')}\n`;
}
