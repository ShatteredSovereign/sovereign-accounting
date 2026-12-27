/**
 * CLI subcommands for Full Local Payroll (`sa payroll ...`) and Zero-Re-Key Migrations (`sa migrate ...`).
 */
import { lstatSync, readFileSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { formatMoney } from '../core/money.ts';
import {
  commitMigration,
  previewMigration,
  type MigrationSource,
} from '../migrations/index.ts';
import {
  buildForm1099NecWorksheet,
  buildForm940Worksheet,
  buildForm941Worksheet,
  buildPayStub,
  buildW2SummaryWorksheet,
  PayrollStore,
  postPayRunToBooks,
  renderPayStubHtml,
  renderPayStubMarkdown,
  type FilingStatus,
  type PayFrequency,
  type PayrollTaxYear,
  type PayType,
  type WorkerKind,
} from '../payroll/index.ts';
import { parseCentsInput } from '../schedules/validate.ts';
import { json, table, UsageError, type Ctx } from './context.ts';

const VALID_SOURCES = new Set<string>(['qbo-iif', 'qbo-csv', 'xero-csv', 'wave-csv', 'trial-balance']);
const TAX_YEAR_2025: PayrollTaxYear = 2025;
const TAX_YEAR_2026: PayrollTaxYear = 2026;
const MAX_MIGRATION_BYTES = 25 * 1024 * 1024;
const RIGHT_ALIGN_RATE_COL = 4;

function strOpt(c: Ctx, name: string, fallback = ''): string {
  const v = c.opts[name];
  return typeof v === 'string' && v.trim() !== '' ? v.trim() : fallback;
}

function reqOpt(c: Ctx, name: string): string {
  const v = strOpt(c, name);
  if (v === '') throw new UsageError(`--${name} is required`);
  return v;
}

function numOpt(c: Ctx, name: string, fallback: number): number {
  const raw = strOpt(c, name);
  if (raw === '') return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n) || !Number.isInteger(n)) throw new UsageError(`--${name} must be an integer`);
  return n;
}

function firstActor(c: Ctx): string {
  const explicit = strOpt(c, 'as');
  if (explicit !== '') return explicit;
  const human = c.books.actors().find((a) => a.kind === 'human');
  return human ? human.handle : 'owner';
}

function parseTaxYear(c: Ctx): PayrollTaxYear {
  const yr = numOpt(c, 'tax-year', numOpt(c, 'year', TAX_YEAR_2026));
  if (yr !== TAX_YEAR_2025 && yr !== TAX_YEAR_2026) throw new UsageError('--tax-year must be 2025 or 2026');
  return yr;
}

function readBoundedMigrationFile(filePath: string): Buffer {
  const resolved = resolve(filePath);
  if (lstatSync(resolved).isSymbolicLink()) throw new UsageError('Refusing symlinked migration input file');
  const st = statSync(resolved);
  if (!st.isFile() || st.size > MAX_MIGRATION_BYTES) {
    throw new UsageError('Migration input file must be a regular file <= 25 MiB');
  }
  return readFileSync(resolved);
}

/** `sa payroll add-worker` — registers or updates a W-2 employee or 1099-NEC contractor. */
export function payrollAddWorkerCommand(c: Ctx): number {
  const workerId = c.args[0] ?? strOpt(c, 'worker');
  if (workerId === '') throw new UsageError('Usage: sa payroll add-worker <workerId> --name N --kind w2|1099 --pay-type salary|hourly|flat --rate CENTS');
  const store = PayrollStore.open(resolve(c.opts.books));
  try {
    const worker = store.upsertWorker({
      workerId,
      name: reqOpt(c, 'name'),
      kind: strOpt(c, 'kind', 'w2') as WorkerKind,
      payType: strOpt(c, 'pay-type', 'salary') as PayType,
      payRateCents: parseCentsInput(reqOpt(c, 'rate'), 'rate'),
      payFrequency: strOpt(c, 'frequency', 'biweekly') as PayFrequency,
      filingStatus: strOpt(c, 'filing-status', 'single') as FilingStatus,
      extraWithholdingCents: parseCentsInput(strOpt(c, 'extra-wh', '0'), 'extra-wh'),
      stateTaxRateBps: numOpt(c, 'state-rate-bps', 0),
      preTaxDeductionCents: parseCentsInput(strOpt(c, 'pre-tax', '0'), 'pre-tax'),
      postTaxDeductionCents: parseCentsInput(strOpt(c, 'post-tax', '0'), 'post-tax'),
      w9OnFile: c.opts['w9'] === true,
      tinLast4: strOpt(c, 'tin-last4', ''),
    });
    if (c.opts.json) { c.io.out(json(worker)); return 0; }
    c.io.out(`Saved ${worker.kind.toUpperCase()} worker ${worker.workerId} (${worker.name})`);
    return 0;
  } finally {
    store.close();
  }
}

/** `sa payroll list-workers` — lists registered W-2 employees and 1099-NEC contractors. */
export function payrollListWorkersCommand(c: Ctx): number {
  const kindRaw = strOpt(c, 'kind');
  const kind = kindRaw === 'w2' || kindRaw === '1099' ? kindRaw : undefined;
  const store = PayrollStore.open(resolve(c.opts.books));
  try {
    const workers = store.listWorkers(kind);
    if (c.opts.json) { c.io.out(json({ workers })); return 0; }
    if (workers.length === 0) { c.io.out('No payroll workers registered yet.'); return 0; }
    c.io.out(
      table(
        ['ID', 'Name', 'Kind', 'Type', 'Rate', 'Freq', 'TIN'],
        workers.map((w) => [
          w.workerId, w.name, w.kind.toUpperCase(), w.payType,
          formatMoney(w.payRateCents), w.payFrequency, w.tinLast4 !== '' ? `***-${w.tinLast4}` : '-',
        ]),
        [RIGHT_ALIGN_RATE_COL],
      ),
    );
    return 0;
  } finally {
    store.close();
  }
}

/** `sa payroll run` — calculates and stores an idempotent pay run. */
export function payrollRunCommand(c: Ctx): number {
  const payDate = strOpt(c, 'date', new Date().toISOString().slice(0, 10));
  const periodStart = strOpt(c, 'period-start', payDate);
  const periodEnd = strOpt(c, 'period-end', payDate);
  const taxYear = parseTaxYear(c);
  const idempotencyKey = strOpt(c, 'idempotency-key', `run-${payDate}-${periodStart}-${periodEnd}`);
  const workerId = strOpt(c, 'worker');
  const store = PayrollStore.open(resolve(c.opts.books));
  try {
    const targets = workerId !== '' ? [workerId] : store.listWorkers().filter((w) => w.active).map((w) => w.workerId);
    if (targets.length === 0) throw new UsageError('No active workers found; register workers with sa payroll add-worker first.');
    const lines = targets.map((id) => ({
      workerId: id,
      regularHoursHundredths: numOpt(c, 'hours', 0),
      overtimeHoursHundredths: numOpt(c, 'overtime', 0),
      bonusCents: parseCentsInput(strOpt(c, 'bonus', '0'), 'bonus'),
      reimbursementCents: parseCentsInput(strOpt(c, 'reimbursement', '0'), 'reimbursement'),
    }));
    const result = store.createPayRun({ idempotencyKey, payDate, periodStart, periodEnd, taxYear, lines });
    if (c.opts.json) { c.io.out(json(result)); return 0; }
    c.io.out(
      `Pay run ${result.run.runId} (${result.created ? 'created' : 'existing idempotent'}): gross ${formatMoney(result.run.totalGrossCents)}, net ${formatMoney(result.run.totalNetCents)}, employer cost ${formatMoney(result.run.totalEmployerCostCents)}`,
    );
    return 0;
  } finally {
    store.close();
  }
}

/** `sa payroll post <runId>` — posts a balanced payroll JE to Books idempotently. */
export function payrollPostCommand(c: Ctx): number {
  const runId = c.args[0] ?? strOpt(c, 'run');
  if (runId === '') throw new UsageError('Usage: sa payroll post <runId> [--as ACTOR]');
  const store = PayrollStore.open(resolve(c.opts.books));
  try {
    const result = postPayRunToBooks(store, c.books, runId, firstActor(c));
    if (c.opts.json) { c.io.out(json(result)); return 0; }
    c.io.out(
      result.alreadyPosted
        ? `Pay run ${runId} was already posted as ledger entry #${result.entryNumber}.`
        : `Posted pay run ${runId} as balanced ledger entry #${result.entryNumber}.`,
    );
    return 0;
  } finally {
    store.close();
  }
}

function formatStubOutput(stub: ReturnType<typeof buildPayStub>, fmt: string): string {
  if (fmt === 'json') return json(stub);
  if (fmt === 'html') return renderPayStubHtml(stub);
  return renderPayStubMarkdown(stub);
}

/** `sa payroll stub <runId> --worker ID [--format md|html|json]` — renders a worker pay stub. */
export function payrollStubCommand(c: Ctx): number {
  const runId = c.args[0] ?? strOpt(c, 'run');
  const workerId = c.args[1] ?? reqOpt(c, 'worker');
  if (runId === '') throw new UsageError('Usage: sa payroll stub <runId> --worker <workerId> [--format md|html|json]');
  const fmt = c.opts.json ? 'json' : strOpt(c, 'format', 'md').toLowerCase();
  const store = PayrollStore.open(resolve(c.opts.books));
  try {
    c.io.out(formatStubOutput(buildPayStub(store, runId, workerId), fmt));
    return 0;
  } finally {
    store.close();
  }
}

/** `sa payroll worksheet <941|940|w2|1099> [--tax-year 2026] [--quarter 1]` — generates CPA/filing worksheets. */
export function payrollWorksheetCommand(c: Ctx): number {
  const kind = (c.args[0] ?? strOpt(c, 'type')).toLowerCase();
  if (kind === '') throw new UsageError('Usage: sa payroll worksheet <941|940|w2|1099> [--tax-year YYYY] [--quarter 1-4]');
  const taxYear = parseTaxYear(c);
  const store = PayrollStore.open(resolve(c.opts.books));
  try {
    let sheet: unknown;
    if (kind === '941') sheet = buildForm941Worksheet(store, taxYear, numOpt(c, 'quarter', 1) as 1 | 2 | 3 | 4);
    else if (kind === '940') sheet = buildForm940Worksheet(store, taxYear);
    else if (kind === 'w2') sheet = buildW2SummaryWorksheet(store, taxYear);
    else if (kind === '1099') sheet = buildForm1099NecWorksheet(store, taxYear);
    else throw new UsageError(`Unknown worksheet type "${kind}". Expected 941, 940, w2, or 1099.`);
    c.io.out(json(sheet));
    return 0;
  } finally {
    store.close();
  }
}

function parseMigrationSource(c: Ctx): MigrationSource {
  const src = reqOpt(c, 'source').toLowerCase();
  if (!VALID_SOURCES.has(src)) {
    throw new UsageError(`Invalid --source "${src}". Expected: qbo-iif, qbo-csv, xero-csv, wave-csv, or trial-balance`);
  }
  return src as MigrationSource;
}

/** `sa migrate preview <file> --source FMT` — dry-run migration preview with balance proof. */
export function migratePreviewCommand(c: Ctx): number {
  const filePath = c.args[0];
  if (!filePath) throw new UsageError('Usage: sa migrate preview <file> --source qbo-iif|qbo-csv|xero-csv|wave-csv|trial-balance');
  const source = parseMigrationSource(c);
  const raw = readBoundedMigrationFile(filePath);
  const report = previewMigration(c.books, source, raw, { openingDate: strOpt(c, 'date', '2026-01-01'), preservePl: c.opts['preserve-pl'] === true });
  if (c.opts.json) { c.io.out(json(report)); return 0; }
  c.io.out(
    `Preview (${source}): ${report.transactionCount} transactions, ${report.mappedAccounts.length} mapped / ${report.unmappedAccounts.length} new accounts, debits ${formatMoney(report.totalDebitsCents)} == credits ${formatMoney(report.totalCreditsCents)} (balanced: ${String(report.balanced)})`,
  );
  return 0;
}

/** `sa migrate import <file> --source FMT` — idempotent commit + post-import trial-balance verification. */
export function migrateImportCommand(c: Ctx): number {
  const filePath = c.args[0];
  if (!filePath) throw new UsageError('Usage: sa migrate import <file> --source qbo-iif|qbo-csv|xero-csv|wave-csv|trial-balance [--as ACTOR]');
  const source = parseMigrationSource(c);
  const raw = readBoundedMigrationFile(filePath);
  const report = commitMigration(c.books, source, raw, {
    booksPath: resolve(c.opts.books),
    actor: firstActor(c),
    openingDate: strOpt(c, 'date', '2026-01-01'),
    preservePl: c.opts['preserve-pl'] === true,
  });
  if (c.opts.json) { c.io.out(json(report)); return 0; }
  c.io.out(
    `Migrated (${source}): created ${report.accountsCreated} accounts, imported ${report.importedCount} entries, skipped ${report.skippedDuplicateCount} duplicates, trial balance verified: ${String(report.trialBalanceVerified)}`,
  );
  return 0;
}
