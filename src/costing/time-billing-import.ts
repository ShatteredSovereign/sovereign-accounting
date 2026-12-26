/**
 * Sealed `sovereign.time-billing.v1` Contract Importer.
 * Deterministic schema validator + SHA-256 idempotency guard (FM-024).
 */
import { createHash } from 'node:crypto';
import { fail } from '../core/errors.ts';
import type { ScheduleJeLine, ScheduleJeProposal } from '../schedules/types.ts';
import {
  assertFiniteInt,
  assertIsoDate,
  assertNonEmptyStr,
  assertNonNegCents,
  assertPosCents,
  buildBalancedJe,
  parseCentsInput,
} from '../schedules/validate.ts';
import type { CostingStore } from './jobs.ts';
import type {
  ApprovedHoursLine,
  ApprovedInvoiceLine,
  StagedPayrollHoursInput,
  TimeBillingHandoffV1,
  TimeBillingImportResult,
} from './types.ts';

const FORBIDDEN_KEYS = new Set<string>(['__proto__', 'constructor', 'prototype']);
const DEFAULT_OT_MULT_BPS = 15_000;
const MAX_HOURS_HUNDREDTHS = 100_000;
const MIN_OT_MULT_BPS = 10_000;
const MAX_OT_MULT_BPS = 30_000;
const HUNDREDTHS_DIVISOR = 100n;
const HUNDREDTHS_HALF = 50n;
const OT_SCALE_DIVISOR = 1_000_000n;
const OT_SCALE_HALF = 500_000n;
const BPS_DIVISOR = 10_000n;
const BPS_HALF = 5_000n;
const HASH_PREVIEW_LEN = 12;

function rejectProtoKeys(obj: unknown, path: string): void {
  if (typeof obj !== 'object' || obj === null) return;
  if (Array.isArray(obj)) {
    for (let i = 0; i < obj.length; i += 1) rejectProtoKeys(obj[i], `${path}[${i}]`);
    return;
  }
  for (const key of Object.keys(obj)) {
    if (FORBIDDEN_KEYS.has(key)) fail('INVALID_INPUT', `Forbidden key "${key}" in ${path}`);
    rejectProtoKeys((obj as Record<string, unknown>)[key], `${path}.${key}`);
  }
}

function parseHoursRow(raw: unknown, idx: number): ApprovedHoursLine {
  if (typeof raw !== 'object' || raw === null) fail('INVALID_INPUT', `approvedHours[${idx}] must be an object`);
  const r = raw as Record<string, unknown>;
  return {
    employeeId: assertNonEmptyStr(r['employeeId'], `approvedHours[${idx}].employeeId`),
    employeeName: assertNonEmptyStr(r['employeeName'], `approvedHours[${idx}].employeeName`),
    jobId: assertNonEmptyStr(r['jobId'], `approvedHours[${idx}].jobId`),
    workDate: assertIsoDate(r['workDate'], `approvedHours[${idx}].workDate`),
    regularHoursHundredths: assertFiniteInt(r['regularHoursHundredths'], `approvedHours[${idx}].regularHoursHundredths`, 0, MAX_HOURS_HUNDREDTHS),
    overtimeHoursHundredths: assertFiniteInt(r['overtimeHoursHundredths'] ?? 0, `approvedHours[${idx}].overtimeHoursHundredths`, 0, MAX_HOURS_HUNDREDTHS),
    ptoHoursHundredths: assertFiniteInt(r['ptoHoursHundredths'] ?? 0, `approvedHours[${idx}].ptoHoursHundredths`, 0, MAX_HOURS_HUNDREDTHS),
    hourlyRateCents: assertPosCents(parseCentsInput(r['hourlyRateCents'], `approvedHours[${idx}].hourlyRateCents`), 'hourlyRateCents'),
    ...(r['overtimeMultiplierBps'] !== undefined
      ? { overtimeMultiplierBps: assertFiniteInt(r['overtimeMultiplierBps'], 'overtimeMultiplierBps', MIN_OT_MULT_BPS, MAX_OT_MULT_BPS) }
      : {}),
  };
}

function parseInvoiceRow(raw: unknown, idx: number): ApprovedInvoiceLine {
  if (typeof raw !== 'object' || raw === null) fail('INVALID_INPUT', `approvedInvoices[${idx}] must be an object`);
  const r = raw as Record<string, unknown>;
  return {
    invoiceNumber: assertNonEmptyStr(r['invoiceNumber'], `approvedInvoices[${idx}].invoiceNumber`),
    invoiceDate: assertIsoDate(r['invoiceDate'], `approvedInvoices[${idx}].invoiceDate`),
    clientName: assertNonEmptyStr(r['clientName'], `approvedInvoices[${idx}].clientName`),
    jobId: assertNonEmptyStr(r['jobId'], `approvedInvoices[${idx}].jobId`),
    amountCents: assertPosCents(parseCentsInput(r['amountCents'], `approvedInvoices[${idx}].amountCents`), 'amountCents'),
    wipReliefCents: assertNonNegCents(parseCentsInput(r['wipReliefCents'] ?? 0n, `approvedInvoices[${idx}].wipReliefCents`), 'wipReliefCents'),
    ...(typeof r['arAccount'] === 'string' ? { arAccount: r['arAccount'].trim() } : {}),
    ...(typeof r['revenueAccount'] === 'string' ? { revenueAccount: r['revenueAccount'].trim() } : {}),
    ...(typeof r['wipAccount'] === 'string' ? { wipAccount: r['wipAccount'].trim() } : {}),
    ...(typeof r['cogsAccount'] === 'string' ? { cogsAccount: r['cogsAccount'].trim() } : {}),
  };
}

function assertHandoffObject(raw: unknown): Record<string, unknown> {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    fail('INVALID_INPUT', 'time-billing handoff must be a JSON object');
  }
  rejectProtoKeys(raw, 'handoff');
  const obj = raw as Record<string, unknown>;
  if (obj['schema'] !== 'sovereign.time-billing.v1') {
    fail('INVALID_INPUT', `Expected schema "sovereign.time-billing.v1", got ${String(obj['schema'])}`);
  }
  return obj;
}

/** Validates an untrusted JSON object against the `sovereign.time-billing.v1` contract. */
export function parseTimeBillingHandoff(raw: unknown): TimeBillingHandoffV1 {
  const obj = assertHandoffObject(raw);
  const handoffId = assertNonEmptyStr(obj['handoffId'], 'handoffId');
  const generatedAt = assertNonEmptyStr(obj['generatedAt'], 'generatedAt');
  const rawHours = obj['approvedHours'];
  const rawInvoices = obj['approvedInvoices'];
  if (!Array.isArray(rawHours) || !Array.isArray(rawInvoices)) {
    fail('INVALID_INPUT', 'approvedHours and approvedInvoices must be arrays');
  }
  if (rawHours.length === 0 && rawInvoices.length === 0) {
    fail('INVALID_INPUT', 'time-billing handoff must contain at least one hours or invoice row');
  }
  return {
    schema: 'sovereign.time-billing.v1',
    handoffId,
    generatedAt,
    approvedHours: rawHours.map((r, i) => parseHoursRow(r, i)),
    approvedInvoices: rawInvoices.map((r, i) => parseInvoiceRow(r, i)),
  };
}

/** Computes a deterministic SHA-256 idempotency hash for a validated handoff. */
export function hashTimeBillingHandoff(handoff: TimeBillingHandoffV1): string {
  const canonical = JSON.stringify({
    schema: handoff.schema,
    handoffId: handoff.handoffId,
    generatedAt: handoff.generatedAt,
    approvedHours: handoff.approvedHours.map((h) => ({ ...h, hourlyRateCents: h.hourlyRateCents.toString() })),
    approvedInvoices: handoff.approvedInvoices.map((inv) => ({
      ...inv,
      amountCents: inv.amountCents.toString(),
      wipReliefCents: inv.wipReliefCents.toString(),
    })),
  });
  return createHash('sha256').update(canonical, 'utf8').digest('hex');
}

function computeDirectLaborCents(row: ApprovedHoursLine): bigint {
  const regAndPto = BigInt(row.regularHoursHundredths + row.ptoHoursHundredths);
  const basePay = (regAndPto * row.hourlyRateCents + HUNDREDTHS_HALF) / HUNDREDTHS_DIVISOR;
  const otMult = BigInt(row.overtimeMultiplierBps ?? DEFAULT_OT_MULT_BPS);
  const otPay = (BigInt(row.overtimeHoursHundredths) * row.hourlyRateCents * otMult + OT_SCALE_HALF) / OT_SCALE_DIVISOR;
  return basePay + otPay;
}

function buildInvoiceJeProposal(inv: ApprovedInvoiceLine): ScheduleJeProposal {
  const lines: ScheduleJeLine[] = [
    { account: inv.arAccount ?? '1200', amountCents: inv.amountCents, memo: `AR ${inv.invoiceNumber} (${inv.clientName})` },
    { account: inv.revenueAccount ?? '4000', amountCents: -inv.amountCents, memo: `Revenue ${inv.invoiceNumber} (job ${inv.jobId})` },
  ];
  if (inv.wipReliefCents > 0n) {
    lines.push(
      { account: inv.cogsAccount ?? '5100', amountCents: inv.wipReliefCents, memo: `WIP relief to COGS (job ${inv.jobId})` },
      { account: inv.wipAccount ?? '1310', amountCents: -inv.wipReliefCents, memo: `Relieve job WIP (job ${inv.jobId})` },
    );
  }
  return buildBalancedJe(`Time-billing invoice ${inv.invoiceNumber} (${inv.jobId})`, inv.invoiceDate, lines);
}

function ingestHoursBatch(
  store: CostingStore,
  rows: readonly ApprovedHoursLine[],
  batchHash: string,
): { readonly staged: StagedPayrollHoursInput[]; readonly labor: bigint; readonly burden: bigint } {
  const staged: StagedPayrollHoursInput[] = [];
  let labor = 0n;
  let burden = 0n;
  for (const h of rows) {
    const job = store.getJob(h.jobId);
    if (job === null) fail('NOT_FOUND', `Approved hours reference unknown jobId: ${h.jobId}`);
    const directLabor = computeDirectLaborCents(h);
    const jobBurden = (directLabor * BigInt(job.laborBurdenBps) + BPS_HALF) / BPS_DIVISOR;
    const totalHrs = h.regularHoursHundredths + h.overtimeHoursHundredths + h.ptoHoursHundredths;
    store.recordCostEntry({
      jobId: h.jobId, entryDate: h.workDate, kind: 'labor', hoursHundredths: totalHrs,
      amountCents: directLabor, memo: `Direct labor: ${h.employeeName} (${h.employeeId})`, sourceBatchHash: batchHash,
    });
    if (jobBurden > 0n) {
      store.recordCostEntry({
        jobId: h.jobId, entryDate: h.workDate, kind: 'burden', amountCents: jobBurden,
        memo: `Labor burden (${job.laborBurdenBps} bps): ${h.employeeName}`, sourceBatchHash: batchHash,
      });
    }
    staged.push({
      employeeId: h.employeeId, employeeName: h.employeeName, jobId: h.jobId, workDate: h.workDate,
      regularHoursHundredths: h.regularHoursHundredths, overtimeHoursHundredths: h.overtimeHoursHundredths,
      ptoHoursHundredths: h.ptoHoursHundredths, directLaborCents: directLabor, laborBurdenCents: jobBurden,
    });
    labor += directLabor;
    burden += jobBurden;
  }
  return { staged, labor, burden };
}

function ingestInvoicesBatch(
  store: CostingStore,
  rows: readonly ApprovedInvoiceLine[],
  batchHash: string,
): { readonly proposals: ScheduleJeProposal[]; readonly billed: bigint; readonly wipRelief: bigint } {
  const proposals: ScheduleJeProposal[] = [];
  let billed = 0n;
  let wipRelief = 0n;
  for (const inv of rows) {
    if (store.getJob(inv.jobId) === null) fail('NOT_FOUND', `Approved invoice references unknown jobId: ${inv.jobId}`);
    store.recordCostEntry({
      jobId: inv.jobId, entryDate: inv.invoiceDate, kind: 'billed_revenue',
      amountCents: inv.amountCents, memo: `Invoice ${inv.invoiceNumber} — ${inv.clientName}`, sourceBatchHash: batchHash,
    });
    if (inv.wipReliefCents > 0n) {
      store.recordCostEntry({
        jobId: inv.jobId, entryDate: inv.invoiceDate, kind: 'wip_relief',
        amountCents: inv.wipReliefCents, memo: `WIP relief for ${inv.invoiceNumber}`, sourceBatchHash: batchHash,
      });
    }
    proposals.push(buildInvoiceJeProposal(inv));
    billed += inv.amountCents;
    wipRelief += inv.wipReliefCents;
  }
  return { proposals, billed, wipRelief };
}

/**
 * Atomically imports a sealed `sovereign.time-billing.v1` handoff into the CostingStore.
 * Rejects duplicate replay via SHA-256 batch hash (FM-024).
 */
export function importTimeBillingHandoff(
  store: CostingStore,
  rawHandoff: unknown,
): TimeBillingImportResult {
  const handoff = parseTimeBillingHandoff(rawHandoff);
  const batchHash = hashTimeBillingHandoff(handoff);
  if (store.hasImportedBatch(batchHash)) {
    fail('DUPLICATE', `Time-billing handoff ${handoff.handoffId} (sha256:${batchHash.slice(0, HASH_PREVIEW_LEN)}) was already imported`);
  }

  const importedAt = new Date().toISOString();
  const outcome = store.transaction(() => {
    const hrs = ingestHoursBatch(store, handoff.approvedHours, batchHash);
    const invs = ingestInvoicesBatch(store, handoff.approvedInvoices, batchHash);
    store.recordImportedBatch({
      batchHash,
      handoffId: handoff.handoffId,
      schemaVersion: handoff.schema,
      importedAt,
      hoursCount: handoff.approvedHours.length,
      invoicesCount: handoff.approvedInvoices.length,
      summaryJson: JSON.stringify({
        totalDirectLaborCents: hrs.labor.toString(),
        totalLaborBurdenCents: hrs.burden.toString(),
        totalBilledRevenueCents: invs.billed.toString(),
        totalWipReliefCents: invs.wipRelief.toString(),
      }),
    });
    return { hrs, invs };
  });

  return {
    batchHash,
    handoffId: handoff.handoffId,
    importedAt,
    hoursImported: handoff.approvedHours.length,
    invoicesImported: handoff.approvedInvoices.length,
    totalDirectLaborCents: outcome.hrs.labor,
    totalLaborBurdenCents: outcome.hrs.burden,
    totalBilledRevenueCents: outcome.invs.billed,
    totalWipReliefCents: outcome.invs.wipRelief,
    stagedPayrollHours: outcome.hrs.staged,
    jeProposals: outcome.invs.proposals,
  };
}
