/**
 * Per-client companion SQLite store for Full Local Payroll (`<books>.payroll.sqlite`).
 * Enforces cross-platform symlink rejection (FM-031), integer-cent math (FM-023),
 * and idempotent pay-run creation (FM-024).
 */
import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fail } from '../core/errors.ts';
import { assertIsoDate, assertNonEmptyStr } from '../schedules/validate.ts';
import { calculatePayLine } from './calculator.ts';
import {
  accumulateYtd,
  assertPayrollStoreNotSymlink,
  deserializePayLine,
  mapRunRow,
  mapWorkerRow,
  serializePayLine,
  sumRunTotals,
  validateWorkerInput,
} from './store-helpers.ts';
import type { TaxTableOverride } from './tax-tables.ts';
import type {
  CreatePayRunResult,
  PayLineCalculation,
  PayRunInput,
  PayRunRecord,
  PayrollTaxYear,
  WorkerInput,
  WorkerKind,
  WorkerRecord,
  WorkerYtdTotals,
} from './types.ts';

const TAX_YEAR_2025 = 2025;
const TAX_YEAR_2026 = 2026;
const VALID_YEARS = new Set<number>([TAX_YEAR_2025, TAX_YEAR_2026]);
const RUN_ID_HEX_LEN = 12;

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS payroll_workers (
  worker_id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  kind TEXT NOT NULL,
  pay_type TEXT NOT NULL,
  pay_rate_cents TEXT NOT NULL,
  pay_frequency TEXT NOT NULL,
  filing_status TEXT NOT NULL,
  extra_withholding_cents TEXT NOT NULL,
  state_tax_rate_bps INTEGER NOT NULL,
  pre_tax_deduction_cents TEXT NOT NULL,
  post_tax_deduction_cents TEXT NOT NULL,
  suta_rate_bps INTEGER NOT NULL,
  suta_wage_base_cents TEXT NOT NULL,
  w9_on_file INTEGER NOT NULL,
  tin_last4 TEXT NOT NULL,
  active INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
) STRICT;
CREATE TABLE IF NOT EXISTS payroll_runs (
  run_id TEXT PRIMARY KEY,
  idempotency_key TEXT NOT NULL UNIQUE,
  pay_date TEXT NOT NULL,
  period_start TEXT NOT NULL,
  period_end TEXT NOT NULL,
  tax_year INTEGER NOT NULL,
  total_gross_cents TEXT NOT NULL,
  total_net_cents TEXT NOT NULL,
  total_employee_taxes_cents TEXT NOT NULL,
  total_employer_taxes_cents TEXT NOT NULL,
  total_employer_cost_cents TEXT NOT NULL,
  ledger_entry_number INTEGER,
  ledger_proposal_id INTEGER,
  created_at TEXT NOT NULL
) STRICT;
CREATE TABLE IF NOT EXISTS payroll_run_lines (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id TEXT NOT NULL,
  worker_id TEXT NOT NULL,
  worker_name TEXT NOT NULL,
  worker_kind TEXT NOT NULL,
  tax_year INTEGER NOT NULL,
  pay_date TEXT NOT NULL,
  line_json TEXT NOT NULL
) STRICT;
`;

/** Derives the companion payroll SQLite path beside a books.sqlite file. */
export function payrollStorePath(booksPath: string): string {
  const resolved = resolve(booksPath);
  return resolved.endsWith('.sqlite')
    ? `${resolved.slice(0, -'.sqlite'.length)}.payroll.sqlite`
    : `${resolved}.payroll.sqlite`;
}

/** Companion SQLite store for workers, pay runs, and line items. */
export class PayrollStore {
  private readonly db: DatabaseSync;
  readonly path: string;

  private constructor(storePath: string) {
    this.path = storePath;
    mkdirSync(dirname(storePath), { recursive: true });
    assertPayrollStoreNotSymlink(storePath);
    this.db = new DatabaseSync(storePath);
    this.db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
    this.db.exec(SCHEMA_SQL);
  }

  /** Opens or creates the companion payroll store beside a books.sqlite path. */
  static open(booksPath: string): PayrollStore {
    return new PayrollStore(payrollStorePath(booksPath));
  }

  /** Closes the underlying SQLite connection. */
  close(): void {
    this.db.close();
  }

  /** Creates or updates a W-2 employee or 1099-NEC contractor. */
  upsertWorker(input: WorkerInput): WorkerRecord {
    const v = validateWorkerInput(input);
    const now = new Date().toISOString();
    const existing = this.getWorker(v.workerId);
    const createdAt = existing ? existing.createdAt : now;
    this.db.prepare(`
      INSERT INTO payroll_workers (
        worker_id, name, kind, pay_type, pay_rate_cents, pay_frequency, filing_status,
        extra_withholding_cents, state_tax_rate_bps, pre_tax_deduction_cents, post_tax_deduction_cents,
        suta_rate_bps, suta_wage_base_cents, w9_on_file, tin_last4, active, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(worker_id) DO UPDATE SET
        name=excluded.name, kind=excluded.kind, pay_type=excluded.pay_type,
        pay_rate_cents=excluded.pay_rate_cents, pay_frequency=excluded.pay_frequency,
        filing_status=excluded.filing_status, extra_withholding_cents=excluded.extra_withholding_cents,
        state_tax_rate_bps=excluded.state_tax_rate_bps, pre_tax_deduction_cents=excluded.pre_tax_deduction_cents,
        post_tax_deduction_cents=excluded.post_tax_deduction_cents, suta_rate_bps=excluded.suta_rate_bps,
        suta_wage_base_cents=excluded.suta_wage_base_cents, w9_on_file=excluded.w9_on_file,
        tin_last4=excluded.tin_last4, active=excluded.active, updated_at=excluded.updated_at
    `).run(
      v.workerId, v.name, v.kind, v.payType, v.payRateCents.toString(), v.payFrequency, v.filingStatus,
      v.extraWithholdingCents.toString(), v.stateTaxRateBps, v.preTaxDeductionCents.toString(),
      v.postTaxDeductionCents.toString(), v.sutaRateBps, v.sutaWageBaseCents.toString(),
      v.w9OnFile ? 1 : 0, v.tinLast4, v.active ? 1 : 0, createdAt, now,
    );
    const saved = this.getWorker(v.workerId);
    if (saved === null) fail('IO', `Failed to read saved worker ${v.workerId}`);
    return saved;
  }

  /** Fetches a worker by ID, or null if not found. */
  getWorker(workerId: string): WorkerRecord | null {
    const row = this.db.prepare('SELECT * FROM payroll_workers WHERE worker_id = ?').get(workerId);
    return row ? mapWorkerRow(row) : null;
  }

  /** Lists all workers, optionally filtered by kind ('w2' | '1099'). */
  listWorkers(kind?: WorkerKind): WorkerRecord[] {
    const rows = kind
      ? (this.db.prepare('SELECT * FROM payroll_workers WHERE kind = ? ORDER BY worker_id').all(kind))
      : (this.db.prepare('SELECT * FROM payroll_workers ORDER BY worker_id').all());
    return rows.map(mapWorkerRow);
  }

  /** Computes a worker's YTD totals for a tax year (optionally through a payDate inclusive). */
  getYtdTotals(workerId: string, taxYear: PayrollTaxYear, throughPayDate?: string): WorkerYtdTotals {
    const rows = throughPayDate
      ? (this.db.prepare('SELECT line_json FROM payroll_run_lines WHERE worker_id = ? AND tax_year = ? AND pay_date <= ? ORDER BY id').all(workerId, taxYear, throughPayDate) as Record<string, unknown>[])
      : (this.db.prepare('SELECT line_json FROM payroll_run_lines WHERE worker_id = ? AND tax_year = ? ORDER BY id').all(workerId, taxYear) as Record<string, unknown>[]);
    return accumulateYtd(rows.map((r) => deserializePayLine(String(r['line_json']))));
  }

  /** Fetches a pay run by runId, or null if absent. */
  getPayRun(runId: string): PayRunRecord | null {
    const row = this.db.prepare('SELECT * FROM payroll_runs WHERE run_id = ?').get(runId);
    return row ? mapRunRow(row) : null;
  }

  /** Fetches a pay run by its idempotency key, or null if absent. */
  getPayRunByIdempotencyKey(idempotencyKey: string): PayRunRecord | null {
    const row = this.db.prepare('SELECT * FROM payroll_runs WHERE idempotency_key = ?').get(idempotencyKey);
    return row ? mapRunRow(row) : null;
  }

  /** Lists all pay runs, optionally filtered by tax year. */
  listPayRuns(taxYear?: PayrollTaxYear): PayRunRecord[] {
    const rows = taxYear !== undefined
      ? (this.db.prepare('SELECT * FROM payroll_runs WHERE tax_year = ? ORDER BY pay_date, run_id').all(taxYear))
      : (this.db.prepare('SELECT * FROM payroll_runs ORDER BY pay_date, run_id').all());
    return rows.map(mapRunRow);
  }

  /** Returns all calculated line items for a pay run. */
  getPayRunLines(runId: string): PayLineCalculation[] {
    const rows = this.db.prepare('SELECT line_json FROM payroll_run_lines WHERE run_id = ? ORDER BY id').all(runId) as Record<string, unknown>[];
    return rows.map((r) => deserializePayLine(String(r['line_json'])));
  }

  /** Returns all pay run lines for a tax year (optionally filtered to a pay_date range). */
  getLinesInDateRange(taxYear: PayrollTaxYear, fromDate?: string, toDate?: string): PayLineCalculation[] {
    const rows = fromDate && toDate
      ? (this.db.prepare('SELECT line_json FROM payroll_run_lines WHERE tax_year = ? AND pay_date >= ? AND pay_date <= ? ORDER BY id').all(taxYear, fromDate, toDate) as Record<string, unknown>[])
      : (this.db.prepare('SELECT line_json FROM payroll_run_lines WHERE tax_year = ? ORDER BY id').all(taxYear) as Record<string, unknown>[]);
    return rows.map((r) => deserializePayLine(String(r['line_json'])));
  }

  /** Creates a deterministic pay run atomically, or returns the existing run if idempotencyKey matches (FM-024). */
  createPayRun(input: PayRunInput, override?: TaxTableOverride): CreatePayRunResult {
    const key = assertNonEmptyStr(input.idempotencyKey, 'idempotencyKey');
    const existing = this.getPayRunByIdempotencyKey(key);
    if (existing !== null) return { run: existing, lines: this.getPayRunLines(existing.runId), created: false };
    assertIsoDate(input.payDate, 'payDate');
    assertIsoDate(input.periodStart, 'periodStart');
    assertIsoDate(input.periodEnd, 'periodEnd');
    if (!VALID_YEARS.has(input.taxYear)) fail('INVALID_INPUT', `Unsupported taxYear: ${String(input.taxYear)}`);
    if (input.lines.length === 0) fail('INVALID_INPUT', 'Pay run requires at least one worker line');

    const calculated = this.calculateAllLines(input, override);
    const runId = `pr-${randomUUID().slice(0, RUN_ID_HEX_LEN)}`;
    this.persistPayRun(runId, key, input, calculated);
    const run = this.getPayRun(runId);
    if (run === null) fail('IO', `Failed to read saved pay run ${runId}`);
    return { run, lines: calculated, created: true };
  }

  /** Records the linked ledger entry and proposal ID on a posted pay run. */
  markRunPosted(runId: string, ledgerEntryNumber: number, ledgerProposalId: number): PayRunRecord {
    this.db.prepare('UPDATE payroll_runs SET ledger_entry_number = ?, ledger_proposal_id = ? WHERE run_id = ?')
      .run(ledgerEntryNumber, ledgerProposalId, runId);
    const updated = this.getPayRun(runId);
    if (updated === null) fail('NOT_FOUND', `Pay run not found: ${runId}`);
    return updated;
  }

  private persistPayRun(runId: string, key: string, input: PayRunInput, lines: readonly PayLineCalculation[]): void {
    const totals = sumRunTotals(lines);
    const now = new Date().toISOString();
    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.db.prepare(`
        INSERT INTO payroll_runs (
          run_id, idempotency_key, pay_date, period_start, period_end, tax_year,
          total_gross_cents, total_net_cents, total_employee_taxes_cents,
          total_employer_taxes_cents, total_employer_cost_cents,
          ledger_entry_number, ledger_proposal_id, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?)
      `).run(
        runId, key, input.payDate, input.periodStart, input.periodEnd, input.taxYear,
        totals.gross.toString(), totals.net.toString(), totals.empTax.toString(),
        totals.erTax.toString(), totals.erCost.toString(), now,
      );
      const insertLine = this.db.prepare(`
        INSERT INTO payroll_run_lines (run_id, worker_id, worker_name, worker_kind, tax_year, pay_date, line_json)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `);
      for (const line of lines) {
        insertLine.run(runId, line.workerId, line.workerName, line.workerKind, input.taxYear, input.payDate, serializePayLine(line));
      }
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  private calculateAllLines(input: PayRunInput, override?: TaxTableOverride): PayLineCalculation[] {
    const seen = new Set<string>();
    const results: PayLineCalculation[] = [];
    for (const lineIn of input.lines) {
      const worker = this.getWorker(lineIn.workerId);
      if (worker === null) fail('NOT_FOUND', `Worker not found: ${lineIn.workerId}`);
      if (seen.has(worker.workerId)) fail('INVALID_INPUT', `Duplicate worker in pay run: ${worker.workerId}`);
      seen.add(worker.workerId);
      const ytd = this.getYtdTotals(worker.workerId, input.taxYear);
      results.push(calculatePayLine(worker, lineIn, ytd, override ? { taxYear: input.taxYear, override } : input.taxYear));
    }
    return results;
  }
}
