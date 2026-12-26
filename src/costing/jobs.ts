/**
 * Per-client companion SQLite store for Job & Cost Accounting (`<books>.costing.sqlite`).
 * Enforces cross-platform symlink rejection (FM-031) and integer-cent math (FM-023).
 */
import { closeSync, constants as fsConstants, existsSync, fstatSync, lstatSync, mkdirSync, openSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fail } from '../core/errors.ts';
import {
  assertFiniteInt,
  assertIsoDate,
  assertNonEmptyStr,
  assertNonNegCents,
} from '../schedules/validate.ts';
import type {
  CostEntryInput,
  CostJobInput,
  CostJobKind,
  CostJobRecord,
  CostJobStatus,
  JobRealizationReport,
  PortfolioRealizationSummary,
} from './types.ts';

const VALID_JOB_KINDS = new Set<string>(['job', 'project', 'department', 'engagement']);
const VALID_JOB_STATUS = new Set<string>(['active', 'closed']);
const VALID_ENTRY_KINDS = new Set<string>(['labor', 'burden', 'expense', 'wip_relief', 'billed_revenue']);
const BPS_SCALE = 10_000n;
const MAX_BUDGET_HOURS_HUNDREDTHS = 100_000_000;
const MAX_BURDEN_BPS = 50_000;
const MAX_ENTRY_HOURS_HUNDREDTHS = 10_000_000;

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS cost_jobs (
  job_id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  kind TEXT NOT NULL,
  client_ref TEXT NOT NULL,
  budget_hours_hundredths INTEGER NOT NULL,
  budget_cost_cents TEXT NOT NULL,
  labor_burden_bps INTEGER NOT NULL,
  status TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS cost_entries (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  job_id TEXT NOT NULL,
  entry_date TEXT NOT NULL,
  kind TEXT NOT NULL,
  hours_hundredths INTEGER NOT NULL,
  amount_cents TEXT NOT NULL,
  memo TEXT NOT NULL,
  source_batch_hash TEXT
) STRICT;

CREATE TABLE IF NOT EXISTS time_billing_batches (
  batch_hash TEXT PRIMARY KEY,
  handoff_id TEXT NOT NULL,
  schema_version TEXT NOT NULL,
  imported_at TEXT NOT NULL,
  hours_count INTEGER NOT NULL,
  invoices_count INTEGER NOT NULL,
  summary_json TEXT NOT NULL
) STRICT;
`;

/** Derives the companion costing SQLite path beside a books.sqlite file. */
export function costingStorePath(booksPath: string): string {
  return `${resolve(booksPath)}.costing.sqlite`;
}

/** Cross-platform symlink rejection (FM-031): lstat + O_NOFOLLOW + fstat. */
export function assertNotSymlinkFile(filePath: string): void {
  if (!existsSync(filePath)) return;
  if (lstatSync(filePath).isSymbolicLink()) {
    fail('NOT_ALLOWED', `Refusing to open symlinked costing database: ${filePath}`);
  }
  const flags = fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0);
  const fd = openSync(filePath, flags);
  try {
    if (!fstatSync(fd).isFile()) {
      fail('NOT_ALLOWED', `Costing database path is not a regular file: ${filePath}`);
    }
  } finally {
    closeSync(fd);
  }
}

function colStr(row: Record<string, unknown>, key: string): string {
  const v = row[key];
  return typeof v === 'string' ? v : '';
}

function colNum(row: Record<string, unknown>, key: string): number {
  const v = row[key];
  return typeof v === 'number' ? v : 0;
}

function mapJobRow(row: Record<string, unknown>): CostJobRecord {
  return {
    jobId: colStr(row, 'job_id'),
    name: colStr(row, 'name'),
    kind: colStr(row, 'kind') as CostJobKind,
    clientRef: colStr(row, 'client_ref'),
    budgetHoursHundredths: colNum(row, 'budget_hours_hundredths'),
    budgetCostCents: BigInt(colStr(row, 'budget_cost_cents')),
    laborBurdenBps: colNum(row, 'labor_burden_bps'),
    status: colStr(row, 'status') as CostJobStatus,
    createdAt: colStr(row, 'created_at'),
    updatedAt: colStr(row, 'updated_at'),
  };
}

function computeBps(numerator: bigint, denominator: bigint): number {
  if (denominator <= 0n) return 0;
  return Number((numerator * BPS_SCALE) / denominator);
}

function validateJobInput(input: CostJobInput): {
  readonly jobId: string;
  readonly name: string;
  readonly kind: CostJobKind;
  readonly status: CostJobStatus;
  readonly budgetHours: number;
  readonly budgetCost: bigint;
  readonly burdenBps: number;
  readonly clientRef: string;
} {
  const jobId = assertNonEmptyStr(input.jobId, 'jobId');
  const name = assertNonEmptyStr(input.name, 'name');
  const kind = input.kind ?? 'job';
  if (!VALID_JOB_KINDS.has(kind)) fail('INVALID_INPUT', `Invalid job kind: ${String(kind)}`);
  const status = input.status ?? 'active';
  if (!VALID_JOB_STATUS.has(status)) fail('INVALID_INPUT', `Invalid job status: ${String(status)}`);
  const budgetHours = assertFiniteInt(input.budgetHoursHundredths ?? 0, 'budgetHoursHundredths', 0, MAX_BUDGET_HOURS_HUNDREDTHS);
  const budgetCost = assertNonNegCents(input.budgetCostCents ?? 0n, 'budgetCostCents');
  const burdenBps = assertFiniteInt(input.laborBurdenBps ?? 0, 'laborBurdenBps', 0, MAX_BURDEN_BPS);
  return { jobId, name, kind, status, budgetHours, budgetCost, burdenBps, clientRef: (input.clientRef ?? '').trim() };
}

function sumJobEntries(rows: readonly Record<string, unknown>[]): {
  actualHours: number; directLabor: bigint; laborBurden: bigint; otherExpense: bigint; wipRelief: bigint; billedRevenue: bigint;
} {
  let actualHours = 0;
  let directLabor = 0n;
  let laborBurden = 0n;
  let otherExpense = 0n;
  let wipRelief = 0n;
  let billedRevenue = 0n;
  for (const r of rows) {
    const k = colStr(r, 'kind');
    const amt = BigInt(colStr(r, 'amount_cents'));
    if (k === 'labor') { directLabor += amt; actualHours += colNum(r, 'hours_hundredths'); }
    else if (k === 'burden') laborBurden += amt;
    else if (k === 'expense') otherExpense += amt;
    else if (k === 'wip_relief') wipRelief += amt;
    else if (k === 'billed_revenue') billedRevenue += amt;
  }
  return { actualHours, directLabor, laborBurden, otherExpense, wipRelief, billedRevenue };
}

/** Companion SQLite store for Job & Cost Accounting. */
export class CostingStore {
  readonly path: string;
  private readonly db: DatabaseSync;

  private constructor(storePath: string) {
    assertNotSymlinkFile(storePath);
    const parent = dirname(storePath);
    if (!existsSync(parent)) mkdirSync(parent, { recursive: true });
    this.path = storePath;
    this.db = new DatabaseSync(storePath);
    this.db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL;');
    this.db.exec(SCHEMA_SQL);
  }

  /** Opens or initializes the per-client costing store beside `booksPath`. */
  static open(booksPath: string): CostingStore {
    return new CostingStore(costingStorePath(booksPath));
  }

  /** Closes the underlying SQLite connection. */
  close(): void {
    this.db.close();
  }

  /** Runs a function inside a single atomic SQLite transaction. */
  transaction<T>(fn: () => T): T {
    this.db.exec('BEGIN IMMEDIATE;');
    try {
      const result = fn();
      this.db.exec('COMMIT;');
      return result;
    } catch (err) {
      this.db.exec('ROLLBACK;');
      throw err;
    }
  }

  /** Creates or updates a job / project / department / engagement cost center. */
  upsertJob(input: CostJobInput): CostJobRecord {
    const v = validateJobInput(input);
    const now = new Date().toISOString();
    const createdAt = this.getJob(v.jobId)?.createdAt ?? now;
    this.db.prepare(`
      INSERT INTO cost_jobs (
        job_id, name, kind, client_ref, budget_hours_hundredths, budget_cost_cents,
        labor_burden_bps, status, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(job_id) DO UPDATE SET
        name = excluded.name, kind = excluded.kind, client_ref = excluded.client_ref,
        budget_hours_hundredths = excluded.budget_hours_hundredths,
        budget_cost_cents = excluded.budget_cost_cents,
        labor_burden_bps = excluded.labor_burden_bps,
        status = excluded.status, updated_at = excluded.updated_at
    `).run(v.jobId, v.name, v.kind, v.clientRef, v.budgetHours, v.budgetCost.toString(), v.burdenBps, v.status, createdAt, now);

    const saved = this.getJob(v.jobId);
    if (saved === null) fail('IO', `Failed to read back saved job: ${v.jobId}`);
    return saved;
  }

  /** Fetches a job by ID, or null if not found. */
  getJob(jobId: string): CostJobRecord | null {
    const row = this.db.prepare('SELECT * FROM cost_jobs WHERE job_id = ?').get(jobId) as Record<string, unknown> | undefined;
    return row === undefined ? null : mapJobRow(row);
  }

  /** Lists all jobs ordered by job_id. */
  listJobs(): readonly CostJobRecord[] {
    const rows = this.db.prepare('SELECT * FROM cost_jobs ORDER BY job_id ASC').all() as Record<string, unknown>[];
    return rows.map(mapJobRow);
  }

  /** Records a cost, WIP relief, or billed revenue entry against an existing job. */
  recordCostEntry(input: CostEntryInput): number {
    const jobId = assertNonEmptyStr(input.jobId, 'jobId');
    if (this.getJob(jobId) === null) fail('NOT_FOUND', `Unknown jobId: ${jobId}`);
    const entryDate = assertIsoDate(input.entryDate, 'entryDate');
    if (!VALID_ENTRY_KINDS.has(input.kind)) fail('INVALID_INPUT', `Invalid cost entry kind: ${String(input.kind)}`);
    const hours = assertFiniteInt(input.hoursHundredths ?? 0, 'hoursHundredths', 0, MAX_ENTRY_HOURS_HUNDREDTHS);
    const amount = assertNonNegCents(input.amountCents, 'amountCents');
    const memo = assertNonEmptyStr(input.memo, 'memo');

    const res = this.db.prepare(`
      INSERT INTO cost_entries (job_id, entry_date, kind, hours_hundredths, amount_cents, memo, source_batch_hash)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(jobId, entryDate, input.kind, hours, amount.toString(), memo, input.sourceBatchHash ?? null);
    return Number(res.lastInsertRowid);
  }

  /** Computes realization, WIP balance, and gross margin for one job. */
  getJobRealization(jobId: string): JobRealizationReport {
    const job = this.getJob(jobId);
    if (job === null) fail('NOT_FOUND', `Unknown jobId: ${jobId}`);
    const rows = this.db.prepare('SELECT kind, hours_hundredths, amount_cents FROM cost_entries WHERE job_id = ?').all(jobId) as Record<string, unknown>[];
    const t = sumJobEntries(rows);
    const totalCost = t.directLabor + t.laborBurden + t.otherExpense;
    const grossMargin = t.billedRevenue - totalCost;
    return {
      jobId: job.jobId, name: job.name, kind: job.kind, status: job.status,
      actualHoursHundredths: t.actualHours, budgetHoursHundredths: job.budgetHoursHundredths,
      directLaborCents: t.directLabor, laborBurdenCents: t.laborBurden, otherExpenseCents: t.otherExpense,
      totalCostCents: totalCost, budgetCostCents: job.budgetCostCents,
      budgetVarianceCents: job.budgetCostCents - totalCost,
      wipReliefCents: t.wipRelief, wipBalanceCents: totalCost - t.wipRelief,
      billedRevenueCents: t.billedRevenue, grossMarginCents: grossMargin,
      grossMarginBps: computeBps(grossMargin, t.billedRevenue),
      realizationBps: computeBps(t.billedRevenue, totalCost),
    };
  }

  /** Computes portfolio-wide realization & gross-margin summary across all jobs. */
  getPortfolioRealization(): PortfolioRealizationSummary {
    const jobs = this.listJobs().map((j) => this.getJobRealization(j.jobId));
    let totalCost = 0n;
    let totalWip = 0n;
    let totalRev = 0n;
    for (const j of jobs) {
      totalCost += j.totalCostCents;
      totalWip += j.wipBalanceCents;
      totalRev += j.billedRevenueCents;
    }
    const totalMargin = totalRev - totalCost;
    return {
      jobCount: jobs.length, totalCostCents: totalCost, totalWipBalanceCents: totalWip,
      totalBilledRevenueCents: totalRev, totalGrossMarginCents: totalMargin,
      portfolioGrossMarginBps: computeBps(totalMargin, totalRev),
      portfolioRealizationBps: computeBps(totalRev, totalCost), jobs,
    };
  }

  /** Checks whether a sealed `sovereign.time-billing.v1` batch hash was already imported (FM-024). */
  hasImportedBatch(batchHash: string): boolean {
    const row = this.db.prepare('SELECT 1 AS hit FROM time_billing_batches WHERE batch_hash = ?').get(batchHash);
    return row !== undefined;
  }

  /** Persists a sealed import batch record for SHA-256 idempotency. */
  recordImportedBatch(record: {
    readonly batchHash: string; readonly handoffId: string; readonly schemaVersion: string;
    readonly importedAt: string; readonly hoursCount: number; readonly invoicesCount: number;
    readonly summaryJson: string;
  }): void {
    this.db.prepare(`
      INSERT INTO time_billing_batches (
        batch_hash, handoff_id, schema_version, imported_at, hours_count, invoices_count, summary_json
      ) VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(
      record.batchHash, record.handoffId, record.schemaVersion, record.importedAt,
      record.hoursCount, record.invoicesCount, record.summaryJson,
    );
  }
}
