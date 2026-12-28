/**
 * CLI subcommands for financial statements, 6-column CPA trial balance, cash flow / cash-basis,
 * statement & carryforward reconciliation, risk-triaged Review Queue, and forensic GL cleanup.
 */
import { resolve } from 'node:path';
import {
  buildBalanceSheet,
  buildIncomeStatement,
  buildSixColumnTrialBalance,
  buildStatementOfCashFlows,
  convertAccrualToCashBasis,
  reconcileStatement,
  verifyCarryforwardParity,
  type AdjustmentLine,
  type CarryforwardParityInput,
  type CashFlowLine,
  type ReconcileInput,
} from '../core/index.ts';
import { buildReviewQueue, DEFAULT_HIGH_VALUE_CENTS } from '../mcp/index.ts';
import type { ForensicScanReport } from '../workpapers/forensic-scan.ts';
import { arg, json, money, opt, print, table, UsageError, type Ctx } from './context.ts';

const DEFAULT_FORENSIC_TAX_YEAR = 2026;

function parseBigIntOpt(raw: string | undefined, flag: string, fallback: bigint): bigint {
  if (raw === undefined) return fallback;
  if (!/^-?[0-9]{1,18}$/.test(raw)) throw new UsageError(`--${flag} must be an integer cents value`);
  return BigInt(raw);
}

function printFormatted(c: Ctx, data: unknown, text: () => string): number {
  const fmt = opt(c, 'format');
  if (fmt !== undefined && fmt !== 'json' && fmt !== 'text') {
    throw new UsageError('--format must be json or text');
  }
  const asJson = c.opts.json || fmt === 'json';
  c.io.out(asJson ? json(data) : text());
  return 0;
}

function renderIncome(c: Ctx, asOf: string | undefined): number {
  const tb = c.books.trialBalance(asOf === undefined ? {} : { asOf });
  const inc = buildIncomeStatement(tb);
  if (c.opts['cash-basis'] === true) {
    const cash = convertAccrualToCashBasis({
      accrualRevenueCents: inc.totalRevenueCents,
      accrualExpenseCents: inc.totalExpenseCents,
      changeInArCents: 0n,
      changeInDeferredRevenueCents: 0n,
      changeInApCents: 0n,
      changeInAccruedExpensesCents: 0n,
    });
    return printFormatted(c, cash, () =>
      `Cash-Basis Summary\n  Revenue:    ${money(cash.cashRevenueCents)}\n  Expenses:   ${money(cash.cashExpenseCents)}\n  Net Income: ${money(cash.cashNetIncomeCents)}`,
    );
  }
  const rows = [
    ...inc.revenue.map((l) => [l.account, l.name, 'Revenue', money(l.amountCents)]),
    ...inc.expenses.map((l) => [l.account, l.name, 'Expense', money(l.amountCents)]),
    ['', 'Net Income', '', money(inc.netIncomeCents)],
  ];
  return printFormatted(c, inc, () => table(['account', 'name', 'section', 'amount'], rows, [3]));
}

function renderBalance(c: Ctx, asOf: string | undefined): number {
  const tb = c.books.trialBalance(asOf === undefined ? {} : { asOf });
  const bs = buildBalanceSheet(tb);
  const rows = [
    ...bs.assets.map((l) => [l.account, l.name, 'Asset', money(l.amountCents)]),
    ...bs.liabilities.map((l) => [l.account, l.name, 'Liability', money(l.amountCents)]),
    ...bs.equity.map((l) => [l.account, l.name, 'Equity', money(l.amountCents)]),
    ['', 'Total Assets', '', money(bs.totalAssetsCents)],
    ['', 'Total Liabilities + Equity', '', money(bs.totalLiabilitiesAndEquityCents)],
  ];
  return printFormatted(c, bs, () =>
    `${table(['account', 'name', 'section', 'amount'], rows, [3])}\nbalanced: ${String(bs.balanced)}`,
  );
}

function collectAdjustments(c: Ctx): readonly AdjustmentLine[] {
  const posted = c.books.proposals('posted').filter((p) => p.entry.kind === 'adjusting');
  const out: AdjustmentLine[] = [];
  for (const p of posted) {
    for (const line of p.entry.lines) {
      out.push({ account: line.account, layer: 'aje', amountCents: BigInt(line.amountCents) });
    }
  }
  return out;
}

function renderSixColumn(c: Ctx, asOf: string | undefined): number {
  const tb = c.books.trialBalance(asOf === undefined ? {} : { asOf });
  const six = buildSixColumnTrialBalance(tb, collectAdjustments(c));
  return printFormatted(c, six, () =>
    table(
      ['account', 'name', 'unadjusted', 'aje', 'adjusted', 'tax'],
      six.rows.map((r) => [
        r.account,
        r.name,
        money(r.unadjustedCents),
        money(r.ajeCents),
        money(r.adjustedCents),
        money(r.taxCents),
      ]),
      [2, 3, 4, 5],
    ),
  );
}

function renderCashFlow(c: Ctx, asOf: string | undefined): number {
  const opening = parseBigIntOpt(opt(c, 'opening-cash'), 'opening-cash', 0n);
  const tb = c.books.trialBalance(asOf === undefined ? {} : { asOf });
  const inc = buildIncomeStatement(tb);
  const lines: CashFlowLine[] = [
    ...inc.revenue.map((l) => ({ description: l.name, section: 'operating' as const, amountCents: l.amountCents })),
    ...inc.expenses.map((l) => ({ description: l.name, section: 'operating' as const, amountCents: -l.amountCents })),
  ];
  const cf = buildStatementOfCashFlows(asOf ?? 'current', opening, lines);
  return printFormatted(c, cf, () =>
    `Statement of Cash Flows (${cf.periodLabel})\n  Opening Cash: ${money(cf.openingCashCents)}\n  Operating:    ${money(cf.operatingCents)}\n  Investing:    ${money(cf.investingCents)}\n  Financing:    ${money(cf.financingCents)}\n  Ending Cash:  ${money(cf.endingCashCents)}`,
  );
}

/** `sa statements [--type income|balance|six-col|cashflow] [--as-of DATE] [--format json|text] [--cash-basis]`. */
export function statementsCommand(c: Ctx): number {
  const type = opt(c, 'type') ?? 'income';
  const asOf = opt(c, 'as-of');
  if (type === 'income') return renderIncome(c, asOf);
  if (type === 'balance') return renderBalance(c, asOf);
  if (type === 'six-col') return renderSixColumn(c, asOf);
  if (type === 'cashflow') return renderCashFlow(c, asOf);
  throw new UsageError('--type must be income, balance, six-col, or cashflow');
}

function strField(v: unknown, fallback = ''): string {
  return typeof v === 'string' ? v : fallback;
}

function parseBigIntField(v: unknown, name: string): bigint {
  if (typeof v === 'number' && Number.isInteger(v)) return BigInt(v);
  if (typeof v === 'string' && /^-?[0-9]+$/.test(v)) return BigInt(v);
  throw new UsageError(`reconcile JSON field "${name}" must be an integer cents value`);
}

function runStatementReconcile(c: Ctx, raw: Readonly<Record<string, unknown>>): number {
  const toStmt = (arr: unknown): ReconcileInput['statementItems'] =>
    (Array.isArray(arr) ? arr : []).map((x: Record<string, unknown>) => ({
      id: strField(x['id']),
      date: strField(x['date']),
      amountCents: parseBigIntField(x['amountCents'], 'amountCents'),
      description: strField(x['description']),
    }));
  const toLedg = (arr: unknown): ReconcileInput['ledgerItems'] =>
    (Array.isArray(arr) ? arr : []).map((x: Record<string, unknown>) => ({
      entryRef: strField(x['entryRef']),
      date: strField(x['date']),
      amountCents: parseBigIntField(x['amountCents'], 'amountCents'),
      memo: strField(x['memo']),
    }));
  const report = reconcileStatement({
    account: strField(raw['account']),
    statementDate: strField(raw['statementDate']),
    openingBalanceCents: parseBigIntField(raw['openingBalanceCents'], 'openingBalanceCents'),
    statementEndingCents: parseBigIntField(raw['statementEndingCents'], 'statementEndingCents'),
    statementItems: toStmt(raw['statementItems']),
    ledgerItems: toLedg(raw['ledgerItems']),
  });
  print(c, report, () =>
    `Reconciliation ${report.account} (${report.statementDate}): ${report.reconciled ? 'RECONCILED' : 'UNRECONCILED'} (diff ${money(report.differenceCents)})`,
  );
  return report.reconciled ? 0 : 1;
}

function runCarryforwardReconcile(c: Ctx, raw: Readonly<Record<string, unknown>>): number {
  const toPerms = (arr: unknown): CarryforwardParityInput['priorPermanentBalances'] =>
    (Array.isArray(arr) ? arr : []).map((x: Record<string, unknown>) => ({
      account: strField(x['account']),
      class: strField(x['class'], 'A') as 'A' | 'L' | 'E' | 'R' | 'X',
      balanceCents: parseBigIntField(x['balanceCents'], 'balanceCents'),
    }));
  const report = verifyCarryforwardParity({
    priorYear: Number(raw['priorYear']),
    nextYear: Number(raw['nextYear']),
    priorRetainedEarningsCents: parseBigIntField(raw['priorRetainedEarningsCents'], 'priorRetainedEarningsCents'),
    priorNetIncomeCents: parseBigIntField(raw['priorNetIncomeCents'], 'priorNetIncomeCents'),
    priorDistributionsCents: parseBigIntField(raw['priorDistributionsCents'], 'priorDistributionsCents'),
    nextOpeningRetainedEarningsCents: parseBigIntField(raw['nextOpeningRetainedEarningsCents'], 'nextOpeningRetainedEarningsCents'),
    priorPermanentBalances: toPerms(raw['priorPermanentBalances']),
    nextOpeningBalances: toPerms(raw['nextOpeningBalances']),
  });
  print(c, report, () =>
    `Carryforward Parity ${report.priorYear}->${report.nextYear}: ${report.passed ? 'PASSED' : `FAILED (${report.mismatches.length} mismatches)`}`,
  );
  return report.passed ? 0 : 1;
}

/** `sa reconcile <input.json> [--type statement|carryforward]`. */
export function reconcileCommand(c: Ctx): number {
  const file = arg(c, 0, 'reconcile input JSON file');
  const raw = JSON.parse(c.readFile(resolve(file))) as Readonly<Record<string, unknown>>;
  const type = opt(c, 'type') ?? 'statement';
  if (type === 'statement') return runStatementReconcile(c, raw);
  if (type === 'carryforward') return runCarryforwardReconcile(c, raw);
  throw new UsageError('--type must be statement or carryforward');
}

/** `sa review-queue [--high-value CENTS]` — displays risk-triaged open proposals. */
export function reviewQueueCommand(c: Ctx): number {
  const threshold = parseBigIntOpt(opt(c, 'high-value'), 'high-value', DEFAULT_HIGH_VALUE_CENTS);
  const items = buildReviewQueue(c.books, threshold);
  return print(c, items, () =>
    items.length === 0
      ? 'Review queue is empty.'
      : table(
          ['proposal', 'date', 'risk', 'max line', 'reasons', 'memo'],
          items.map((it) => [
            `P-${String(it.proposalId)}`,
            it.date,
            it.riskLevel,
            money(it.maxAbsLineCents),
            it.reasons.join(','),
            it.memo,
          ]),
          [3],
        ),
  );
}

function parseForensicYear(raw: string | undefined): number {
  if (raw === undefined) return DEFAULT_FORENSIC_TAX_YEAR;
  if (!/^[0-9]{4}$/.test(raw)) throw new UsageError('--year must be a four-digit year');
  return Number(raw);
}

function forensicScanText(report: ForensicScanReport): string {
  const rows = report.findings.map((f) => [f.kind, f.account, f.varianceCents.toString(), f.summary]);
  const questions = report.pbcQuestions.map((q) => `- ${q.question}`);
  return [
    `Forensic GL cleanup for ${String(report.taxYear)}: ${String(report.findingCount)} finding(s).`,
    rows.length === 0 ? 'No findings.' : table(['kind', 'account', 'cents', 'summary'], rows, [2]),
    'PBC questions:',
    ...(questions.length === 0 ? ['(none)'] : questions),
    `PROPOSED AJEs (not posted): ${String(report.ajeProposals.length)}`,
  ].join('\n');
}

/** `sa forensic scan [--year YYYY] [--json]` */
export async function forensicScanCommand(c: Ctx): Promise<number> {
  const { runForensicScan } = await import('../workpapers/forensic-scan.ts');
  const report = runForensicScan(c.books, { taxYear: parseForensicYear(opt(c, 'year')) });
  return print(c, report, () => forensicScanText(report));
}

/** `sa forensic draft --as HANDLE [--year YYYY]` stages PROPOSED AJEs; never posts. */
export async function forensicDraftCommand(c: Ctx): Promise<number> {
  const actor = opt(c, 'as');
  if (actor === undefined) throw new UsageError('missing --as <handle>');
  const { runForensicScan } = await import('../workpapers/forensic-scan.ts');
  const { stageForensicAjeProposals } = await import('../workpapers/forensic-aje.ts');
  const report = runForensicScan(c.books, { taxYear: parseForensicYear(opt(c, 'year')) });
  const ids = stageForensicAjeProposals(c.books, report.ajeProposals, actor);
  return print(c, { proposalIds: ids, posted: false }, () =>
    `Staged ${String(ids.length)} PROPOSED forensic AJE(s) in the Review Queue. Nothing was posted.`,
  );
}
