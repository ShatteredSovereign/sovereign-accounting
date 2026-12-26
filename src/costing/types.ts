/**
 * Types for Job & Cost Accounting Core and the sealed `sovereign.time-billing.v1` contract.
 */
import type { ScheduleJeProposal } from '../schedules/types.ts';

/** Cost center category. */
export type CostJobKind = 'job' | 'project' | 'department' | 'engagement';

/** Cost center lifecycle status. */
export type CostJobStatus = 'active' | 'closed';

/** Input to create or update a job / cost center. */
export interface CostJobInput {
  readonly jobId: string;
  readonly name: string;
  readonly kind?: CostJobKind;
  readonly clientRef?: string;
  readonly budgetHoursHundredths?: number;
  readonly budgetCostCents?: bigint;
  readonly laborBurdenBps?: number;
  readonly status?: CostJobStatus;
}

/** Stored job / cost center record. */
export interface CostJobRecord {
  readonly jobId: string;
  readonly name: string;
  readonly kind: CostJobKind;
  readonly clientRef: string;
  readonly budgetHoursHundredths: number;
  readonly budgetCostCents: bigint;
  readonly laborBurdenBps: number;
  readonly status: CostJobStatus;
  readonly createdAt: string;
  readonly updatedAt: string;
}

/** Cost entry kind tracked in the job subledger. */
export type CostEntryKind = 'labor' | 'burden' | 'expense' | 'wip_relief' | 'billed_revenue';

/** Input to record a cost or billing event on a job. */
export interface CostEntryInput {
  readonly jobId: string;
  readonly entryDate: string;
  readonly kind: CostEntryKind;
  readonly hoursHundredths?: number;
  readonly amountCents: bigint;
  readonly memo: string;
  readonly sourceBatchHash?: string;
}

/** Realization & gross-margin metrics for one job or engagement. */
export interface JobRealizationReport {
  readonly jobId: string;
  readonly name: string;
  readonly kind: CostJobKind;
  readonly status: CostJobStatus;
  readonly actualHoursHundredths: number;
  readonly budgetHoursHundredths: number;
  readonly directLaborCents: bigint;
  readonly laborBurdenCents: bigint;
  readonly otherExpenseCents: bigint;
  readonly totalCostCents: bigint;
  readonly budgetCostCents: bigint;
  readonly budgetVarianceCents: bigint;
  readonly wipReliefCents: bigint;
  readonly wipBalanceCents: bigint;
  readonly billedRevenueCents: bigint;
  readonly grossMarginCents: bigint;
  readonly grossMarginBps: number;
  readonly realizationBps: number;
}

/** Portfolio-level realization summary across all jobs. */
export interface PortfolioRealizationSummary {
  readonly jobCount: number;
  readonly totalCostCents: bigint;
  readonly totalWipBalanceCents: bigint;
  readonly totalBilledRevenueCents: bigint;
  readonly totalGrossMarginCents: bigint;
  readonly portfolioGrossMarginBps: number;
  readonly portfolioRealizationBps: number;
  readonly jobs: readonly JobRealizationReport[];
}

/** Approved hours row in a `sovereign.time-billing.v1` handoff. */
export interface ApprovedHoursLine {
  readonly employeeId: string;
  readonly employeeName: string;
  readonly jobId: string;
  readonly workDate: string;
  readonly regularHoursHundredths: number;
  readonly overtimeHoursHundredths: number;
  readonly ptoHoursHundredths: number;
  readonly hourlyRateCents: bigint;
  readonly overtimeMultiplierBps?: number;
}

/** Approved invoice row in a `sovereign.time-billing.v1` handoff. */
export interface ApprovedInvoiceLine {
  readonly invoiceNumber: string;
  readonly invoiceDate: string;
  readonly clientName: string;
  readonly jobId: string;
  readonly amountCents: bigint;
  readonly wipReliefCents: bigint;
  readonly arAccount?: string;
  readonly revenueAccount?: string;
  readonly wipAccount?: string;
  readonly cogsAccount?: string;
}

/** Sealed `sovereign.time-billing.v1` handoff payload. */
export interface TimeBillingHandoffV1 {
  readonly schema: 'sovereign.time-billing.v1';
  readonly handoffId: string;
  readonly generatedAt: string;
  readonly approvedHours: readonly ApprovedHoursLine[];
  readonly approvedInvoices: readonly ApprovedInvoiceLine[];
}

/** Staged hourly payroll input emitted by the importer. */
export interface StagedPayrollHoursInput {
  readonly employeeId: string;
  readonly employeeName: string;
  readonly jobId: string;
  readonly workDate: string;
  readonly regularHoursHundredths: number;
  readonly overtimeHoursHundredths: number;
  readonly ptoHoursHundredths: number;
  readonly directLaborCents: bigint;
  readonly laborBurdenCents: bigint;
}

/** Result of importing a sealed `sovereign.time-billing.v1` handoff. */
export interface TimeBillingImportResult {
  readonly batchHash: string;
  readonly handoffId: string;
  readonly importedAt: string;
  readonly hoursImported: number;
  readonly invoicesImported: number;
  readonly totalDirectLaborCents: bigint;
  readonly totalLaborBurdenCents: bigint;
  readonly totalBilledRevenueCents: bigint;
  readonly totalWipReliefCents: bigint;
  readonly stagedPayrollHours: readonly StagedPayrollHoursInput[];
  readonly jeProposals: readonly ScheduleJeProposal[];
}
