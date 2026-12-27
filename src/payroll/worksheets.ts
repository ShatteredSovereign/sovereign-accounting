/**
 * Deterministic offline pay stubs (HTML/Markdown/JSON) and CPA/filing tax worksheets
 * (Form 941, Form 940, W-2 box summary, 1099-NEC summary).
 * Explicitly labeled as CPA/filing worksheets; never claims to e-file with the IRS.
 */
import { fail } from '../core/errors.ts';
import { formatMoney } from '../core/money.ts';
import { escapeHtml } from '../ui/design-system/escape.ts';
import type { PayrollStore } from './store.ts';
import { form1099NecThresholdCents, getPayrollTaxTable } from './tax-tables.ts';
import type {
  Form1099NecRow,
  Form1099NecWorksheet,
  Form940Worksheet,
  Form941Worksheet,
  PayrollTaxYear,
  PayStubData,
  W2EmployeeRow,
  W2SummaryWorksheet,
} from './types.ts';

/** Standard CPA/filing worksheet disclaimer. */
export const WORKSHEET_DISCLAIMER =
  'CPA/filing worksheet only — generated offline from local payroll records. Does not e-file with the IRS or state agencies.';

const QUARTER_RANGES: ReadonlyMap<number, readonly [string, string]> = new Map([
  [1, ['01-01', '03-31']],
  [2, ['04-01', '06-30']],
  [3, ['07-01', '09-30']],
  [4, ['10-01', '12-31']],
]);

/** Builds structured pay stub data (current period + YTD through payDate). */
export function buildPayStub(store: PayrollStore, runId: string, workerId: string): PayStubData {
  const run = store.getPayRun(runId);
  if (run === null) fail('NOT_FOUND', `Pay run not found: ${runId}`);
  const worker = store.getWorker(workerId);
  if (worker === null) fail('NOT_FOUND', `Worker not found: ${workerId}`);
  const current = store.getPayRunLines(runId).find((l) => l.workerId === workerId);
  if (current === undefined) fail('NOT_FOUND', `Worker ${workerId} was not in pay run ${runId}`);
  const ytd = store.getYtdTotals(workerId, run.taxYear, run.payDate);
  return { run, worker, current, ytd };
}

/** Renders a pay stub as plain Markdown. */
export function renderPayStubMarkdown(stub: PayStubData): string {
  const c = stub.current;
  const y = stub.ytd;
  const maskedTin = stub.worker.tinLast4 !== '' ? `***-**-${stub.worker.tinLast4}` : 'Not on file';
  return [
    `# Pay Stub — ${stub.worker.name} (${stub.worker.kind.toUpperCase()})`,
    `- **Pay Run**: ${stub.run.runId} | **Pay Date**: ${stub.run.payDate}`,
    `- **Period**: ${stub.run.periodStart} to ${stub.run.periodEnd} | **TIN**: ${maskedTin}`,
    '',
    '| Item | Current | YTD |',
    '|---|---:|---:|',
    `| Gross Pay | ${formatMoney(c.grossPayCents)} | ${formatMoney(y.grossPayCents)} |`,
    `| Pre-Tax Deductions | ${formatMoney(c.preTaxDeductionCents)} | ${formatMoney(y.preTaxDeductionCents)} |`,
    `| Federal Income Tax | ${formatMoney(c.federalWithholdingCents)} | ${formatMoney(y.federalWithholdingCents)} |`,
    `| State Income Tax | ${formatMoney(c.stateWithholdingCents)} | ${formatMoney(y.stateWithholdingCents)} |`,
    `| Social Security Tax | ${formatMoney(c.ssEmployeeCents)} | ${formatMoney(y.ssEmployeeCents)} |`,
    `| Medicare Tax | ${formatMoney(c.medicareEmployeeCents + c.addlMedicareEmployeeCents)} | ${formatMoney(y.medicareEmployeeCents + y.addlMedicareEmployeeCents)} |`,
    `| Post-Tax Deductions | ${formatMoney(c.postTaxDeductionCents)} | ${formatMoney(y.postTaxDeductionCents)} |`,
    `| **Net Pay** | **${formatMoney(c.netPayCents)}** | **${formatMoney(y.netPayCents)}** |`,
    '',
    `_${WORKSHEET_DISCLAIMER}_`,
  ].join('\n');
}

/** Renders a printable, XSS-safe HTML pay stub. */
export function renderPayStubHtml(stub: PayStubData): string {
  const c = stub.current;
  const y = stub.ytd;
  const name = escapeHtml(stub.worker.name);
  const tin = stub.worker.tinLast4 !== '' ? `***-**-${escapeHtml(stub.worker.tinLast4)}` : 'Not on file';
  const rows: readonly [string, bigint, bigint][] = [
    ['Gross Pay', c.grossPayCents, y.grossPayCents],
    ['Pre-Tax Deductions', c.preTaxDeductionCents, y.preTaxDeductionCents],
    ['Federal Income Tax', c.federalWithholdingCents, y.federalWithholdingCents],
    ['State Income Tax', c.stateWithholdingCents, y.stateWithholdingCents],
    ['Social Security Tax', c.ssEmployeeCents, y.ssEmployeeCents],
    ['Medicare Tax', c.medicareEmployeeCents + c.addlMedicareEmployeeCents, y.medicareEmployeeCents + y.addlMedicareEmployeeCents],
    ['Post-Tax Deductions', c.postTaxDeductionCents, y.postTaxDeductionCents],
    ['Net Pay', c.netPayCents, y.netPayCents],
  ];
  const trs = rows
    .map(([label, cur, ytdVal]) => `<tr><td>${escapeHtml(label)}</td><td style="text-align:right">${formatMoney(cur)}</td><td style="text-align:right">${formatMoney(ytdVal)}</td></tr>`)
    .join('');
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Pay Stub - ${name}</title></head><body style="font-family:system-ui,sans-serif;max-width:680px;margin:24px auto"><h1>Pay Stub: ${name}</h1><p><strong>Run:</strong> ${escapeHtml(stub.run.runId)} &middot; <strong>Pay Date:</strong> ${escapeHtml(stub.run.payDate)} &middot; <strong>Period:</strong> ${escapeHtml(stub.run.periodStart)} to ${escapeHtml(stub.run.periodEnd)} &middot; <strong>TIN:</strong> ${tin}</p><table style="width:100%;border-collapse:collapse" border="1" cellpadding="6"><thead><tr><th style="text-align:left">Line Item</th><th style="text-align:right">Current</th><th style="text-align:right">YTD</th></tr></thead><tbody>${trs}</tbody></table><p style="font-size:12px;color:#555">${escapeHtml(WORKSHEET_DISCLAIMER)}</p></body></html>`;
}

const BPS_SCALE = 10_000n;

function sum941Lines(lines: readonly ReturnType<PayrollStore['getLinesInDateRange']>[number][], addlRateBps: bigint) {
  const empSet = new Set<string>();
  let wages = 0n; let fedWh = 0n; let ssWages = 0n; let ssTax = 0n;
  let medWages = 0n; let medTax = 0n; let addlTax = 0n; let addlWages = 0n;
  for (const l of lines) {
    empSet.add(l.workerId);
    wages += l.federalTaxableCents;
    fedWh += l.federalWithholdingCents;
    ssWages += l.ssTaxableCents;
    ssTax += l.ssEmployeeCents + l.ssEmployerCents;
    medWages += l.medicareTaxableCents;
    medTax += l.medicareEmployeeCents + l.medicareEmployerCents;
    addlTax += l.addlMedicareEmployeeCents;
    if (l.addlMedicareEmployeeCents > 0n && addlRateBps > 0n) {
      addlWages += (l.addlMedicareEmployeeCents * BPS_SCALE) / addlRateBps;
    }
  }
  return { empCount: empSet.size, wages, fedWh, ssWages, ssTax, medWages, medTax, addlWages, addlTax };
}

/** Builds a quarterly Form 941 CPA/filing worksheet. */
export function buildForm941Worksheet(
  store: PayrollStore,
  taxYear: PayrollTaxYear,
  quarter: 1 | 2 | 3 | 4,
): Form941Worksheet {
  const range = QUARTER_RANGES.get(quarter);
  if (range === undefined) fail('INVALID_INPUT', `Quarter must be 1, 2, 3, or 4 (got ${String(quarter)})`);
  const lines = store.getLinesInDateRange(taxYear, `${taxYear}-${range[0]}`, `${taxYear}-${range[1]}`).filter((l) => l.workerKind === 'w2');
  const s = sum941Lines(lines, getPayrollTaxTable(taxYear).addlMedicareRateBps);
  return {
    worksheetType: 'form-941',
    disclaimer: WORKSHEET_DISCLAIMER,
    taxYear,
    quarter,
    employeeCount: s.empCount,
    totalWagesCents: s.wages,
    federalIncomeTaxWithheldCents: s.fedWh,
    taxableSsWagesCents: s.ssWages,
    totalSsTaxCents: s.ssTax,
    taxableMedicareWagesCents: s.medWages,
    totalMedicareTaxCents: s.medTax,
    taxableAddlMedicareWagesCents: s.addlWages,
    addlMedicareTaxCents: s.addlTax,
    totalTaxesCents: s.fedWh + s.ssTax + s.medTax + s.addlTax,
  };
}

/** Builds an annual Form 940 FUTA CPA/filing worksheet. */
export function buildForm940Worksheet(store: PayrollStore, taxYear: PayrollTaxYear): Form940Worksheet {
  const lines = store.getLinesInDateRange(taxYear).filter((l) => l.workerKind === 'w2');
  let totalPaymentsCents = 0n;
  let taxableFutaWagesCents = 0n;
  let futaTaxCents = 0n;
  for (const l of lines) {
    totalPaymentsCents += l.grossPayCents - l.reimbursementCents;
    taxableFutaWagesCents += l.futaTaxableCents;
    futaTaxCents += l.futaEmployerCents;
  }
  return {
    worksheetType: 'form-940',
    disclaimer: WORKSHEET_DISCLAIMER,
    taxYear,
    totalPaymentsCents,
    paymentsAboveFutaCapCents: totalPaymentsCents - taxableFutaWagesCents,
    taxableFutaWagesCents,
    futaTaxCents,
  };
}

/** Builds an annual W-2 box summary CPA/filing worksheet for all W-2 employees. */
export function buildW2SummaryWorksheet(store: PayrollStore, taxYear: PayrollTaxYear): W2SummaryWorksheet {
  const employees: W2EmployeeRow[] = [];
  for (const w of store.listWorkers('w2')) {
    const ytd = store.getYtdTotals(w.workerId, taxYear);
    if (ytd.grossPayCents === 0n) continue;
    const box1 = ytd.taxableWagesCents - ytd.preTaxDeductionCents;
    employees.push({
      workerId: w.workerId,
      name: w.name,
      tinLast4: w.tinLast4,
      box1WagesCents: box1,
      box2FedWithheldCents: ytd.federalWithholdingCents,
      box3SsWagesCents: ytd.ssTaxableCents,
      box4SsTaxCents: ytd.ssEmployeeCents,
      box5MedicareWagesCents: ytd.medicareTaxableCents,
      box6MedicareTaxCents: ytd.medicareEmployeeCents + ytd.addlMedicareEmployeeCents,
      box12PreTaxCents: ytd.preTaxDeductionCents,
      box16StateWagesCents: box1,
      box17StateTaxCents: ytd.stateWithholdingCents,
    });
  }
  return { worksheetType: 'form-w2', disclaimer: WORKSHEET_DISCLAIMER, taxYear, employees };
}

/** Builds an annual 1099-NEC CPA/filing worksheet with the tax-year threshold and missing-W-9 flags. */
export function buildForm1099NecWorksheet(store: PayrollStore, taxYear: PayrollTaxYear): Form1099NecWorksheet {
  const contractors: Form1099NecRow[] = [];
  const filingThresholdCents = form1099NecThresholdCents(taxYear);
  for (const w of store.listWorkers('1099')) {
    const ytd = store.getYtdTotals(w.workerId, taxYear);
    if (ytd.grossPayCents === 0n) continue;
    const comp = ytd.taxableWagesCents;
    const meetsFilingThreshold = comp >= filingThresholdCents;
    contractors.push({
      workerId: w.workerId,
      name: w.name,
      tinLast4: w.tinLast4,
      w9OnFile: w.w9OnFile,
      box1NonemployeeCompCents: comp,
      meetsFilingThreshold,
      missingW9Warning: meetsFilingThreshold && !w.w9OnFile,
    });
  }
  return {
    worksheetType: 'form-1099-nec',
    disclaimer: WORKSHEET_DISCLAIMER,
    taxYear,
    filingThresholdCents,
    contractors,
  };
}
