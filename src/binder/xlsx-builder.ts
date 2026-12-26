/**
 * Multi-tab formatted .xlsx engagement binder workbook builder using src/xlsx/ (FM-016, FM-023).
 * Generates 5 tabs: Tie_Out_Summary, Trial_Balance, Balance_Sheet, Income_Statement, General_Ledger.
 */
import { formatCentsDecimal, neutralizeFormulaCell } from '../export/sanitize.ts';
import { buildSheetXml, writeZip, type XlsxCell } from '../xlsx/index.ts';
import type { BinderReportBundle } from './types.ts';

const BINDER_CONTENT_TYPES_XML = [
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
  '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">',
  '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>',
  '<Default Extension="xml" ContentType="application/xml"/>',
  '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>',
  '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>',
  '<Override PartName="/xl/worksheets/sheet2.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>',
  '<Override PartName="/xl/worksheets/sheet3.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>',
  '<Override PartName="/xl/worksheets/sheet4.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>',
  '<Override PartName="/xl/worksheets/sheet5.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>',
  '</Types>',
].join('');

const BINDER_ROOT_RELS_XML = [
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
  '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">',
  '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>',
  '</Relationships>',
].join('');

const BINDER_WORKBOOK_XML = [
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
  '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">',
  '<sheets>',
  '<sheet name="Tie_Out_Summary" sheetId="1" r:id="rId1"/>',
  '<sheet name="Trial_Balance" sheetId="2" r:id="rId2"/>',
  '<sheet name="Balance_Sheet" sheetId="3" r:id="rId3"/>',
  '<sheet name="Income_Statement" sheetId="4" r:id="rId4"/>',
  '<sheet name="General_Ledger" sheetId="5" r:id="rId5"/>',
  '</sheets>',
  '</workbook>',
].join('');

const BINDER_WORKBOOK_RELS_XML = [
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
  '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">',
  '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>',
  '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/>',
  '<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet3.xml"/>',
  '<Relationship Id="rId4" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet4.xml"/>',
  '<Relationship Id="rId5" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet5.xml"/>',
  '</Relationships>',
].join('');

function safeStr(v: string): XlsxCell {
  return { kind: 'string', value: neutralizeFormulaCell(v) };
}

function moneyNum(cents: bigint): XlsxCell {
  return { kind: 'number', value: Number(formatCentsDecimal(cents)) };
}

function buildTieOutSheet(bundle: BinderReportBundle): string {
  const tbLast = Math.max(2, bundle.tb.rows.length + 1);
  const debitFormula = `SUM(Trial_Balance!D2:D${tbLast})`;
  const creditFormula = `SUM(Trial_Balance!E2:E${tbLast})`;
  const rows: XlsxCell[][] = [
    [safeStr('Field'), safeStr('Value')],
    [safeStr('Client'), safeStr(`${bundle.clientName} (${bundle.clientId})`)],
    [safeStr('Period'), safeStr(bundle.periodLabel)],
    [safeStr('Preset'), safeStr(bundle.presetLabel)],
    [safeStr('Basis'), safeStr(bundle.basis)],
    [safeStr('Exported At'), safeStr(bundle.exportedAt)],
    [safeStr('TB Balanced'), safeStr(bundle.tb.balanced ? 'YES' : 'NO')],
    [safeStr('TB Total Debits'), { kind: 'formula', formula: debitFormula, value: Number(formatCentsDecimal(bundle.tb.totalDebitCents)) }],
    [safeStr('TB Total Credits'), { kind: 'formula', formula: creditFormula, value: Number(formatCentsDecimal(bundle.tb.totalCreditCents)) }],
    [safeStr('Total Assets'), moneyNum(bundle.bs.totalAssetsCents)],
    [safeStr('Total Liabilities & Equity'), moneyNum(bundle.bs.totalLiabilitiesAndEquityCents)],
    [safeStr('Net Income'), moneyNum(bundle.pnl.netIncomeCents)],
    [safeStr('Signed Milestones'), { kind: 'number', value: bundle.signOffStamps.filter((s) => s.signed).length }],
  ];
  return buildSheetXml(rows);
}

function buildTrialBalanceSheet(bundle: BinderReportBundle): string {
  const rows: XlsxCell[][] = [
    [safeStr('Account'), safeStr('Name'), safeStr('Class'), safeStr('Debit'), safeStr('Credit'), safeStr('Net')],
  ];
  for (const r of bundle.tb.rows) {
    rows.push([
      safeStr(r.account),
      safeStr(r.name),
      safeStr(r.class),
      moneyNum(r.debitCents),
      moneyNum(r.creditCents),
      moneyNum(r.balanceCents),
    ]);
  }
  const lastRow = Math.max(2, rows.length);
  rows.push([
    safeStr('TOTAL'),
    safeStr(''),
    safeStr(''),
    { kind: 'formula', formula: `SUM(D2:D${lastRow})`, value: Number(formatCentsDecimal(bundle.tb.totalDebitCents)) },
    { kind: 'formula', formula: `SUM(E2:E${lastRow})`, value: Number(formatCentsDecimal(bundle.tb.totalCreditCents)) },
    moneyNum(bundle.tb.totalDebitCents - bundle.tb.totalCreditCents),
  ]);
  return buildSheetXml(rows);
}

function buildBalanceSheetTab(bundle: BinderReportBundle): string {
  const rows: XlsxCell[][] = [[safeStr('Section'), safeStr('Account'), safeStr('Name'), safeStr('Balance')]];
  for (const line of bundle.bs.assets) {
    rows.push([safeStr('Assets'), safeStr(line.account), safeStr(line.name), moneyNum(line.amountCents)]);
  }
  rows.push([safeStr('TOTAL ASSETS'), safeStr(''), safeStr(''), moneyNum(bundle.bs.totalAssetsCents)]);
  for (const line of bundle.bs.liabilities) {
    rows.push([safeStr('Liabilities'), safeStr(line.account), safeStr(line.name), moneyNum(line.amountCents)]);
  }
  for (const line of bundle.bs.equity) {
    rows.push([safeStr('Equity'), safeStr(line.account), safeStr(line.name), moneyNum(line.amountCents)]);
  }
  rows.push([safeStr('Current Net Income'), safeStr(''), safeStr(''), moneyNum(bundle.bs.currentNetIncomeCents)]);
  rows.push([safeStr('TOTAL LIABILITIES & EQUITY'), safeStr(''), safeStr(''), moneyNum(bundle.bs.totalLiabilitiesAndEquityCents)]);
  return buildSheetXml(rows);
}

function buildIncomeStatementTab(bundle: BinderReportBundle): string {
  const rows: XlsxCell[][] = [[safeStr('Section'), safeStr('Account'), safeStr('Name'), safeStr('Amount')]];
  for (const line of bundle.pnl.revenue) {
    rows.push([safeStr('Revenue'), safeStr(line.account), safeStr(line.name), moneyNum(line.amountCents)]);
  }
  rows.push([safeStr('TOTAL REVENUE'), safeStr(''), safeStr(''), moneyNum(bundle.pnl.totalRevenueCents)]);
  for (const line of bundle.pnl.expenses) {
    rows.push([safeStr('Expenses'), safeStr(line.account), safeStr(line.name), moneyNum(line.amountCents)]);
  }
  rows.push([safeStr('TOTAL EXPENSES'), safeStr(''), safeStr(''), moneyNum(bundle.pnl.totalExpenseCents)]);
  rows.push([safeStr('NET INCOME'), safeStr(''), safeStr(''), moneyNum(bundle.pnl.netIncomeCents)]);
  return buildSheetXml(rows);
}

function glXlsxRow(acct: BinderReportBundle['gl'][number], line: BinderReportBundle['gl'][number]['lines'][number]): XlsxCell[] {
  const debit = line.amountCents > 0n ? line.amountCents : 0n;
  const credit = line.amountCents < 0n ? -line.amountCents : 0n;
  return [
    safeStr(acct.account),
    safeStr(acct.name),
    safeStr(line.date),
    { kind: 'number', value: line.entry },
    safeStr(line.memo),
    moneyNum(debit),
    moneyNum(credit),
    moneyNum(line.balanceCents),
  ];
}

function buildGeneralLedgerTab(bundle: BinderReportBundle): string {
  const header: XlsxCell[] = [safeStr('Account'), safeStr('Name'), safeStr('Date'), safeStr('Entry'), safeStr('Memo'), safeStr('Debit'), safeStr('Credit'), safeStr('RunningBalance')];
  const body = bundle.gl.flatMap((acct) => acct.lines.map((line) => glXlsxRow(acct, line)));
  return buildSheetXml([header, ...body]);
}

function utf8(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

/** Builds the complete 5-tab engagement binder .xlsx archive bytes. */
export function buildBinderWorkbookBytes(bundle: BinderReportBundle): Uint8Array {
  return writeZip([
    { name: '[Content_Types].xml', data: utf8(BINDER_CONTENT_TYPES_XML) },
    { name: '_rels/.rels', data: utf8(BINDER_ROOT_RELS_XML) },
    { name: 'xl/workbook.xml', data: utf8(BINDER_WORKBOOK_XML) },
    { name: 'xl/_rels/workbook.xml.rels', data: utf8(BINDER_WORKBOOK_RELS_XML) },
    { name: 'xl/worksheets/sheet1.xml', data: utf8(buildTieOutSheet(bundle)) },
    { name: 'xl/worksheets/sheet2.xml', data: utf8(buildTrialBalanceSheet(bundle)) },
    { name: 'xl/worksheets/sheet3.xml', data: utf8(buildBalanceSheetTab(bundle)) },
    { name: 'xl/worksheets/sheet4.xml', data: utf8(buildIncomeStatementTab(bundle)) },
    { name: 'xl/worksheets/sheet5.xml', data: utf8(buildGeneralLedgerTab(bundle)) },
  ]);
}
