/**
 * CLI subcommands for Real-World CPA Schedules & Job/Cost Accounting (`sovereign.time-billing.v1`).
 */
import { closeSync, constants as fsConstants, fstatSync, lstatSync, openSync, readFileSync } from 'node:fs';
import { formatMoney } from '../core/money.ts';
import { CostingStore, importTimeBillingHandoff } from '../costing/index.ts';
import {
  computeLoanAmortization,
  computeMerchantGrossUp,
  computeRetainedEarningsTieOut,
  computeScorpBasis,
  parseCentsInput,
  parseMerchantPayoutCsv,
  type MerchantProvider,
} from '../schedules/index.ts';
import { arg, opt, print, table, UsageError, type Ctx } from './context.ts';

const MAX_CLI_FILE_BYTES = 2 * 1024 * 1024;

function readSafeUtf8File(filePath: string): string {
  if (lstatSync(filePath).isSymbolicLink()) {
    throw new UsageError(`Refusing to read symlinked file: ${filePath}`);
  }
  const flags = fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0);
  const fd = openSync(filePath, flags);
  try {
    const st = fstatSync(fd);
    if (!st.isFile()) throw new UsageError(`Not a regular file: ${filePath}`);
    if (st.size > MAX_CLI_FILE_BYTES) throw new UsageError(`File exceeds 2 MiB limit: ${filePath}`);
    return readFileSync(fd, 'utf8');
  } finally {
    closeSync(fd);
  }
}

function reqOpt(c: Ctx, name: string): string {
  const v = opt(c, name);
  if (v === undefined || v.trim() === '') throw new UsageError(`Missing required option --${name}`);
  return v.trim();
}

/** `sa schedule-re --prior-year YYYY --year YYYY --prior-re CENTS --net-income CENTS --distributions CENTS --current-re CENTS [--prior-adj CENTS] [--json]` */
export function scheduleReCommand(c: Ctx): number {
  const res = computeRetainedEarningsTieOut({
    priorReturnYear: Number(reqOpt(c, 'prior-year')),
    currentYear: Number(reqOpt(c, 'year')),
    priorEndingReCents: parseCentsInput(reqOpt(c, 'prior-re'), 'prior-re'),
    netIncomeCents: parseCentsInput(reqOpt(c, 'net-income'), 'net-income'),
    distributionsCents: parseCentsInput(reqOpt(c, 'distributions'), 'distributions'),
    priorPeriodAdjCents: parseCentsInput(opt(c, 'prior-adj') ?? '0', 'prior-adj'),
    currentEndingReCents: parseCentsInput(reqOpt(c, 'current-re'), 'current-re'),
  });
  return print(
    c,
    {
      tiedOut: res.tiedOut,
      expectedEndingReCents: res.expectedEndingReCents.toString(),
      currentEndingReCents: res.currentEndingReCents.toString(),
      discrepancyCents: res.discrepancyCents.toString(),
      hasAdjustmentProposal: res.adjustmentProposal !== null,
    },
    () =>
      table(
        ['LINE', 'AMOUNT'],
        res.workpaperLines.map((l) => [l.label, formatMoney(l.amountCents)]),
      ),
  );
}

/** `sa schedule-merchant <csv-file> [--provider stripe|square|shopify|other] [--json]` */
export function scheduleMerchantCommand(c: Ctx): number {
  const filePath = arg(c, 0, 'payout-csv-file');
  const provider = (opt(c, 'provider') ?? 'stripe') as MerchantProvider;
  const rows = parseMerchantPayoutCsv(readSafeUtf8File(filePath));
  const res = computeMerchantGrossUp({ provider, rows });
  return print(
    c,
    {
      provider: res.provider,
      rowCount: res.rowCount,
      totalGrossCents: res.totalGrossCents.toString(),
      totalFeeCents: res.totalFeeCents.toString(),
      totalRefundCents: res.totalRefundCents.toString(),
      totalChargebackCents: res.totalChargebackCents.toString(),
      totalNetDepositCents: res.totalNetDepositCents.toString(),
      proposalCount: res.proposals.length,
    },
    () =>
      table(
        ['PROVIDER', 'ROWS', 'GROSS', 'FEES', 'NET DEPOSIT'],
        [[res.provider, String(res.rowCount), formatMoney(res.totalGrossCents), formatMoney(res.totalFeeCents), formatMoney(res.totalNetDepositCents)]],
      ),
  );
}

/** `sa schedule-loan --name NAME --principal CENTS --rate-bps BPS --months N --start YYYY-MM-DD [--escrow CENTS] [--json]` */
export function scheduleLoanCommand(c: Ctx): number {
  const res = computeLoanAmortization({
    loanName: reqOpt(c, 'name'),
    principalCents: parseCentsInput(reqOpt(c, 'principal'), 'principal'),
    annualRateBps: Number(reqOpt(c, 'rate-bps')),
    termMonths: Number(reqOpt(c, 'months')),
    startDate: reqOpt(c, 'start'),
    escrowCents: parseCentsInput(opt(c, 'escrow') ?? '0', 'escrow'),
  });
  return print(
    c,
    {
      loanName: res.loanName,
      termMonths: res.termMonths,
      regularPaymentCents: res.regularPaymentCents.toString(),
      totalInterestCents: res.totalInterestCents.toString(),
      totalPaymentsCents: res.totalPaymentsCents.toString(),
      finalEndingBalanceCents: res.schedule[res.schedule.length - 1]?.endingBalanceCents.toString() ?? '0',
    },
    () =>
      table(
        ['LOAN', 'MONTHS', 'PAYMENT', 'TOTAL INTEREST', 'TOTAL PAID'],
        [[res.loanName, String(res.termMonths), formatMoney(res.regularPaymentCents), formatMoney(res.totalInterestCents), formatMoney(res.totalPaymentsCents)]],
      ),
  );
}

/** `sa schedule-scorp --shareholder NAME --year YYYY --stock-basis CENTS --debt-basis CENTS --income CENTS --distributions CENTS --nondeductible CENTS --losses CENTS [--debt-face CENTS] [--json]` */
export function scheduleScorpCommand(c: Ctx): number {
  const debtBasis = parseCentsInput(reqOpt(c, 'debt-basis'), 'debt-basis');
  const res = computeScorpBasis({
    shareholderName: reqOpt(c, 'shareholder'),
    taxYear: Number(reqOpt(c, 'year')),
    beginningStockBasisCents: parseCentsInput(reqOpt(c, 'stock-basis'), 'stock-basis'),
    beginningDebtBasisCents: debtBasis,
    beginningDebtFaceCents: opt(c, 'debt-face') !== undefined ? parseCentsInput(opt(c, 'debt-face'), 'debt-face') : debtBasis,
    incomeIncreasesCents: parseCentsInput(reqOpt(c, 'income'), 'income'),
    distributionsCents: parseCentsInput(reqOpt(c, 'distributions'), 'distributions'),
    nonDeductibleExpensesCents: parseCentsInput(reqOpt(c, 'nondeductible'), 'nondeductible'),
    lossesAndDeductionsCents: parseCentsInput(reqOpt(c, 'losses'), 'losses'),
  });
  return print(
    c,
    {
      shareholderName: res.shareholderName,
      taxYear: res.taxYear,
      endingStockBasisCents: res.endingStockBasisCents.toString(),
      endingDebtBasisCents: res.endingDebtBasisCents.toString(),
      excessDistributionCapitalGainCents: res.excessDistributionCapitalGainCents.toString(),
      capitalGainAlert: res.capitalGainAlert,
      suspendedLossCarryforwardCents: res.suspendedLossCarryforwardCents.toString(),
    },
    () =>
      table(
        ['SHAREHOLDER', 'END STOCK', 'END DEBT', 'CAP GAIN', 'SUSPENDED LOSS'],
        [[res.shareholderName, formatMoney(res.endingStockBasisCents), formatMoney(res.endingDebtBasisCents), formatMoney(res.excessDistributionCapitalGainCents), formatMoney(res.suspendedLossCarryforwardCents)]],
      ),
  );
}

/** `sa costing-summary [--json]` */
export function costingSummaryCommand(c: Ctx): number {
  const store = CostingStore.open(c.books.path);
  try {
    const summary = store.getPortfolioRealization();
    return print(
      c,
      {
        jobCount: summary.jobCount,
        totalCostCents: summary.totalCostCents.toString(),
        totalWipBalanceCents: summary.totalWipBalanceCents.toString(),
        totalBilledRevenueCents: summary.totalBilledRevenueCents.toString(),
        totalGrossMarginCents: summary.totalGrossMarginCents.toString(),
        portfolioGrossMarginBps: summary.portfolioGrossMarginBps,
        portfolioRealizationBps: summary.portfolioRealizationBps,
      },
      () =>
        table(
          ['JOB', 'COST', 'WIP', 'BILLED', 'MARGIN', 'REALIZATION'],
          summary.jobs.map((j) => [
            j.jobId, formatMoney(j.totalCostCents), formatMoney(j.wipBalanceCents),
            formatMoney(j.billedRevenueCents), formatMoney(j.grossMarginCents),
            `${(j.realizationBps / 100).toFixed(1)}%`,
          ]),
        ),
    );
  } finally {
    store.close();
  }
}

/** `sa import-time-billing <handoff.json> [--json]` */
export function importTimeBillingCommand(c: Ctx): number {
  const filePath = arg(c, 0, 'handoff-json-file');
  const raw = JSON.parse(readSafeUtf8File(filePath)) as unknown;
  const store = CostingStore.open(c.books.path);
  try {
    const res = importTimeBillingHandoff(store, raw);
    return print(
      c,
      {
        batchHash: res.batchHash,
        handoffId: res.handoffId,
        hoursImported: res.hoursImported,
        invoicesImported: res.invoicesImported,
        totalDirectLaborCents: res.totalDirectLaborCents.toString(),
        totalLaborBurdenCents: res.totalLaborBurdenCents.toString(),
        totalBilledRevenueCents: res.totalBilledRevenueCents.toString(),
        jeProposalCount: res.jeProposals.length,
      },
      () =>
        table(
          ['HANDOFF', 'HOURS', 'INVOICES', 'DIRECT LABOR', 'BILLED'],
          [[res.handoffId, String(res.hoursImported), String(res.invoicesImported), formatMoney(res.totalDirectLaborCents), formatMoney(res.totalBilledRevenueCents)]],
        ),
    );
  } finally {
    store.close();
  }
}
