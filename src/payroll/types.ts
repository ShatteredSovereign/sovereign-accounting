/**
 * Domain types for Full Local Payroll (W-2 employees & 1099-NEC contractors).
 * All monetary amounts are represented as exact bigint cents (FM-023).
 */

/** Worker tax classification. */
export type WorkerKind = 'w2' | '1099';

/** Worker compensation basis. */
export type PayType = 'salary' | 'hourly' | 'flat';

/** W-2 pay period frequency. */
export type PayFrequency = 'weekly' | 'biweekly' | 'semimonthly' | 'monthly';

/** Federal W-4 filing status. */
export type FilingStatus = 'single' | 'married' | 'head_of_household';

/** Supported offline IRS Pub 15-T tax years. */
export type PayrollTaxYear = 2025 | 2026;

/** Input to create or update a payroll worker. */
export interface WorkerInput {
  readonly workerId: string;
  readonly name: string;
  readonly kind: WorkerKind;
  readonly payType: PayType;
  readonly payRateCents: bigint;
  readonly payFrequency?: PayFrequency;
  readonly filingStatus?: FilingStatus;
  readonly extraWithholdingCents?: bigint;
  readonly stateTaxRateBps?: number;
  readonly preTaxDeductionCents?: bigint;
  readonly postTaxDeductionCents?: bigint;
  readonly sutaRateBps?: number;
  readonly sutaWageBaseCents?: bigint;
  readonly w9OnFile?: boolean;
  readonly tinLast4?: string;
  readonly active?: boolean;
}

/** Persisted payroll worker record. */
export interface WorkerRecord {
  readonly workerId: string;
  readonly name: string;
  readonly kind: WorkerKind;
  readonly payType: PayType;
  readonly payRateCents: bigint;
  readonly payFrequency: PayFrequency;
  readonly filingStatus: FilingStatus;
  readonly extraWithholdingCents: bigint;
  readonly stateTaxRateBps: number;
  readonly preTaxDeductionCents: bigint;
  readonly postTaxDeductionCents: bigint;
  readonly sutaRateBps: number;
  readonly sutaWageBaseCents: bigint;
  readonly w9OnFile: boolean;
  readonly tinLast4: string;
  readonly active: boolean;
  readonly createdAt: string;
  readonly updatedAt: string;
}

/** Prior year-to-date wage accumulations for wage-base cap enforcement. */
export interface WorkerYtdTotals {
  readonly grossPayCents: bigint;
  readonly taxableWagesCents: bigint;
  readonly federalWithholdingCents: bigint;
  readonly stateWithholdingCents: bigint;
  readonly ssTaxableCents: bigint;
  readonly ssEmployeeCents: bigint;
  readonly medicareTaxableCents: bigint;
  readonly medicareEmployeeCents: bigint;
  readonly addlMedicareEmployeeCents: bigint;
  readonly futaTaxableCents: bigint;
  readonly sutaTaxableCents: bigint;
  readonly preTaxDeductionCents: bigint;
  readonly postTaxDeductionCents: bigint;
  readonly netPayCents: bigint;
}

/** One worker's pay inputs for a single pay run. */
export interface PayRunLineInput {
  readonly workerId: string;
  readonly regularHoursHundredths?: number;
  readonly overtimeHoursHundredths?: number;
  readonly bonusCents?: bigint;
  readonly reimbursementCents?: bigint;
  readonly flatAmountCents?: bigint;
}

/** Input to create a deterministic, idempotent pay run. */
export interface PayRunInput {
  readonly idempotencyKey: string;
  readonly payDate: string;
  readonly periodStart: string;
  readonly periodEnd: string;
  readonly taxYear: PayrollTaxYear;
  readonly lines: readonly PayRunLineInput[];
}

/** Calculated payroll breakdown for one worker in one pay run. */
export interface PayLineCalculation {
  readonly workerId: string;
  readonly workerName: string;
  readonly workerKind: WorkerKind;
  readonly regularPayCents: bigint;
  readonly overtimePayCents: bigint;
  readonly bonusCents: bigint;
  readonly reimbursementCents: bigint;
  readonly grossPayCents: bigint;
  readonly preTaxDeductionCents: bigint;
  readonly federalTaxableCents: bigint;
  readonly federalWithholdingCents: bigint;
  readonly stateWithholdingCents: bigint;
  readonly ssTaxableCents: bigint;
  readonly ssEmployeeCents: bigint;
  readonly ssEmployerCents: bigint;
  readonly medicareTaxableCents: bigint;
  readonly medicareEmployeeCents: bigint;
  readonly addlMedicareEmployeeCents: bigint;
  readonly medicareEmployerCents: bigint;
  readonly futaTaxableCents: bigint;
  readonly futaEmployerCents: bigint;
  readonly sutaTaxableCents: bigint;
  readonly sutaEmployerCents: bigint;
  readonly postTaxDeductionCents: bigint;
  readonly totalEmployeeTaxesCents: bigint;
  readonly netPayCents: bigint;
  readonly totalEmployerTaxesCents: bigint;
  readonly employerTotalCostCents: bigint;
}

/** Persisted pay run header record. */
export interface PayRunRecord {
  readonly runId: string;
  readonly idempotencyKey: string;
  readonly payDate: string;
  readonly periodStart: string;
  readonly periodEnd: string;
  readonly taxYear: PayrollTaxYear;
  readonly totalGrossCents: bigint;
  readonly totalNetCents: bigint;
  readonly totalEmployeeTaxesCents: bigint;
  readonly totalEmployerTaxesCents: bigint;
  readonly totalEmployerCostCents: bigint;
  readonly ledgerEntryNumber: number | null;
  readonly ledgerProposalId: number | null;
  readonly createdAt: string;
}

/** Result of creating or retrieving an idempotent pay run. */
export interface CreatePayRunResult {
  readonly run: PayRunRecord;
  readonly lines: readonly PayLineCalculation[];
  readonly created: boolean;
}

/** Configurable ledger account numbers used when posting payroll JEs. */
export interface PayrollAccountMap {
  readonly wagesExpense: string;
  readonly contractorExpense: string;
  readonly employerTaxExpense: string;
  readonly federalWithholdingLiab: string;
  readonly stateWithholdingLiab: string;
  readonly ficaLiab: string;
  readonly futaSutaLiab: string;
  readonly deductionsLiab: string;
  readonly payrollCash: string;
}

/** Structured pay stub combining current period and YTD totals. */
export interface PayStubData {
  readonly run: PayRunRecord;
  readonly worker: WorkerRecord;
  readonly current: PayLineCalculation;
  readonly ytd: WorkerYtdTotals;
}

/** Quarterly Form 941 CPA/filing worksheet. */
export interface Form941Worksheet {
  readonly worksheetType: 'form-941';
  readonly disclaimer: string;
  readonly taxYear: PayrollTaxYear;
  readonly quarter: 1 | 2 | 3 | 4;
  readonly employeeCount: number;
  readonly totalWagesCents: bigint;
  readonly federalIncomeTaxWithheldCents: bigint;
  readonly taxableSsWagesCents: bigint;
  readonly totalSsTaxCents: bigint;
  readonly taxableMedicareWagesCents: bigint;
  readonly totalMedicareTaxCents: bigint;
  readonly taxableAddlMedicareWagesCents: bigint;
  readonly addlMedicareTaxCents: bigint;
  readonly totalTaxesCents: bigint;
}

/** Annual Form 940 FUTA CPA/filing worksheet. */
export interface Form940Worksheet {
  readonly worksheetType: 'form-940';
  readonly disclaimer: string;
  readonly taxYear: PayrollTaxYear;
  readonly totalPaymentsCents: bigint;
  readonly paymentsAboveFutaCapCents: bigint;
  readonly taxableFutaWagesCents: bigint;
  readonly futaTaxCents: bigint;
}

/** Annual W-2 box summary row for one W-2 employee. */
export interface W2EmployeeRow {
  readonly workerId: string;
  readonly name: string;
  readonly tinLast4: string;
  readonly box1WagesCents: bigint;
  readonly box2FedWithheldCents: bigint;
  readonly box3SsWagesCents: bigint;
  readonly box4SsTaxCents: bigint;
  readonly box5MedicareWagesCents: bigint;
  readonly box6MedicareTaxCents: bigint;
  readonly box12PreTaxCents: bigint;
  readonly box16StateWagesCents: bigint;
  readonly box17StateTaxCents: bigint;
}

/** Annual W-2 CPA/filing worksheet. */
export interface W2SummaryWorksheet {
  readonly worksheetType: 'form-w2';
  readonly disclaimer: string;
  readonly taxYear: PayrollTaxYear;
  readonly employees: readonly W2EmployeeRow[];
}

/** Annual 1099-NEC summary row for one contractor. */
export interface Form1099NecRow {
  readonly workerId: string;
  readonly name: string;
  readonly tinLast4: string;
  readonly w9OnFile: boolean;
  readonly box1NonemployeeCompCents: bigint;
  readonly meetsFilingThreshold: boolean;
  readonly missingW9Warning: boolean;
}

/** Annual 1099-NEC CPA/filing worksheet. */
export interface Form1099NecWorksheet {
  readonly worksheetType: 'form-1099-nec';
  readonly disclaimer: string;
  readonly taxYear: PayrollTaxYear;
  readonly filingThresholdCents: bigint;
  readonly contractors: readonly Form1099NecRow[];
}
