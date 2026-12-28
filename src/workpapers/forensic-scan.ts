/**
 * Deterministic Forensic GL Cleanup Engine. Read-only scan of posted books;
 * correcting AJEs are drafted separately and never auto-posted.
 */
import type { Books } from '../core/books.ts';
import { evaluateRoundingVariance, type RoundingVarianceResult } from '../core/rounding-variance.ts';
import { detectRetainedEarningsBreak } from './forensic-re.ts';
import { detectAbnormalSigns, detectSuspenseBalances } from './forensic-offset.ts';
import { detectExpensedCapex, detectMispostedDisposals, detectMispostedLoans } from './forensic-mispost.ts';
import { detectTxnOutliers, detectYoyVariances } from './forensic-yoy.ts';
import { buildPbcQuestions } from './forensic-pbc.ts';
import { draftForensicAjeProposals } from './forensic-aje.ts';
import {
  resolveForensicOptions,
  type ForensicAccount,
  type ForensicAjeProposal,
  type ForensicFinding,
  type ForensicPbcQuestion,
  type ForensicScanOptions,
} from './forensic-types.ts';

/** Optional external-document comparison evaluated under the two-tier rounding standard. */
export interface ForensicExternalComparison {
  readonly label: string;
  readonly expectedCents: bigint;
  readonly actualCents: bigint;
  readonly toleranceCents?: bigint;
}

/** Full forensic scan report. Scan itself never writes to the ledger. */
export interface ForensicScanReport {
  readonly taxYear: number;
  readonly findings: readonly ForensicFinding[];
  readonly yoyFindings: readonly ForensicFinding[];
  readonly pbcQuestions: readonly ForensicPbcQuestion[];
  readonly ajeProposals: readonly ForensicAjeProposal[];
  readonly rounding: readonly RoundingVarianceResult[];
  readonly findingCount: number;
}

function accountsOf(books: Books): ForensicAccount[] {
  return books.accounts().map((a) => ({ number: a.number, name: a.name, class: a.class, normal: a.normal }));
}

function yearBounds(year: number): { readonly from: string; readonly to: string; readonly begin: string } {
  return { from: `${String(year)}-01-01`, to: `${String(year)}-12-31`, begin: `${String(year)}-01-01` };
}

function scanBounds(options: ReturnType<typeof resolveForensicOptions>): { readonly from: string; readonly to: string; readonly begin: string } {
  const year = yearBounds(options.taxYear);
  return { from: options.fromDate ?? year.from, to: options.asOfDate ?? year.to, begin: year.begin };
}

function collectBalanceFindings(books: Books, options: ReturnType<typeof resolveForensicOptions>): ForensicFinding[] {
  const accounts = accountsOf(books);
  const current = scanBounds(options);
  const prior = yearBounds(options.priorYear);
  const asOfTb = books.trialBalance({ asOf: current.to });
  const findings: ForensicFinding[] = [];
  const re = detectRetainedEarningsBreak({
    accounts,
    priorYearEndTb: books.trialBalance({ asOf: prior.to }),
    priorYearPeriodTb: books.periodTrialBalance({ from: prior.from, to: prior.to }),
    currentYearBeginTb: books.trialBalance({ asOf: current.begin }),
    taxYear: options.taxYear,
  });
  if (re !== null) findings.push(re);
  findings.push(...detectAbnormalSigns(asOfTb, accounts));
  findings.push(...detectSuspenseBalances(asOfTb, accounts, options.suspenseThresholdCents));
  return findings;
}

function collectActivityFindings(books: Books, options: ReturnType<typeof resolveForensicOptions>): ForensicFinding[] {
  const accounts = accountsOf(books);
  const current = scanBounds(options);
  const prior = yearBounds(options.priorYear);
  const ledgers = books.generalLedger({ from: current.from, to: current.to });
  return [
    ...detectExpensedCapex(ledgers, accounts, options.capitalizationThresholdCents),
    ...detectMispostedLoans(ledgers, accounts),
    ...detectMispostedDisposals(ledgers, accounts),
    ...detectYoyVariances(
      books.periodTrialBalance({ from: current.from, to: current.to }),
      books.periodTrialBalance({ from: prior.from, to: prior.to }),
      options.yoyPctThreshold,
      options.yoyDollarThresholdCents,
    ),
    ...detectTxnOutliers(ledgers, options.outlierMultiple),
  ];
}

function roundingChecks(
  books: Books,
  extras: readonly ForensicExternalComparison[],
  asOf?: string,
): RoundingVarianceResult[] {
  const tb = asOf === undefined ? books.trialBalance() : books.trialBalance({ asOf });
  const internal = evaluateRoundingVariance({
    expectedCents: tb.totalDebitCents,
    actualCents: tb.totalCreditCents,
    tier: 'internal',
    label: 'Internal trial balance',
  });
  const external = extras.map((row) => evaluateRoundingVariance({
    expectedCents: row.expectedCents,
    actualCents: row.actualCents,
    tier: 'external',
    label: row.label,
    ...(row.toleranceCents === undefined ? {} : { toleranceCents: row.toleranceCents }),
  }));
  return [internal, ...external];
}

/**
 * Run the forensic scan on posted books. Deterministic: the same ledger and
 * options always produce the same findings, questions, and AJE drafts.
 */
export function runForensicScan(
  books: Books,
  options: ForensicScanOptions,
  extras: readonly ForensicExternalComparison[] = [],
): ForensicScanReport {
  const resolved = resolveForensicOptions(options);
  const findings = [...collectBalanceFindings(books, resolved), ...collectActivityFindings(books, resolved)];
  const yoyFindings = findings.filter((f) => f.kind === 'yoy_variance' || f.kind === 'txn_outlier');
  return {
    taxYear: resolved.taxYear,
    findings,
    yoyFindings,
    pbcQuestions: buildPbcQuestions(findings),
    ajeProposals: draftForensicAjeProposals(findings, accountsOf(books), resolved.asOfDate ?? `${String(resolved.taxYear)}-12-31`),
    rounding: roundingChecks(books, extras, resolved.asOfDate),
    findingCount: findings.length,
  };
}
