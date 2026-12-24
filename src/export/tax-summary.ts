/**
 * Standardized, versioned TaxSummaryJson handoff emitter (schemaVersion "1.0")
 * with deterministic RFC 8785 canonical JSON + SHA-256 integrity seal.
 */
import { canonicalize, type Json } from '../core/canonical.ts';
import { fail } from '../core/errors.ts';
import type { AccountClass } from '../core/events.ts';
import { sha256, toHex } from '../core/hash.ts';
import { isoDate } from '../core/validate.ts';
import {
  assertSafeObjectKeys,
  formatCentsDecimal,
  validateBalancedEntry,
  validateTrialBalance,
} from './sanitize.ts';
import {
  DEFAULT_CURRENCY,
  TAX_SUMMARY_SCHEMA_VERSION,
  type ExportOutput,
  type ExportTrialBalanceRow,
  type TaxCategoryRollup,
  type TaxSummaryAccountLine,
  type TaxSummaryAjeItem,
  type TaxSummaryInput,
  type TaxSummaryJson,
  type TaxSummaryTotals,
} from './types.ts';

const JSON_MIME = 'application/json; charset=utf-8';
const JSON_EXT = '.json';
const JSON_INDENT = 2;
const MIN_TAX_YEAR = 1900;
const MAX_TAX_YEAR = 2200;

const DEFAULT_TAX_CATEGORY: Readonly<Record<AccountClass, string>> = {
  A: 'balance_sheet.assets',
  L: 'balance_sheet.liabilities',
  E: 'balance_sheet.equity',
  R: 'income_statement.revenue',
  X: 'income_statement.expenses',
};

interface RollupBucket {
  category: string;
  accountClass: AccountClass;
  debitCents: bigint;
  creditCents: bigint;
  netBalanceCents: bigint;
  accounts: TaxSummaryAccountLine[];
}

function resolveCategory(
  row: ExportTrialBalanceRow,
  categoryMap?: Readonly<Record<string, string>>,
): string {
  if (row.taxCategory !== undefined && row.taxCategory.trim().length > 0) {
    return row.taxCategory.trim();
  }
  const mapped = categoryMap !== undefined && Object.hasOwn(categoryMap, row.accountNumber)
    ? categoryMap[row.accountNumber]
    : undefined;
  if (mapped !== undefined && mapped.trim().length > 0) {
    return mapped.trim();
  }
  return DEFAULT_TAX_CATEGORY[row.class];
}

function buildRollups(input: TaxSummaryInput): {
  rollups: TaxCategoryRollup[];
  classBalances: Record<AccountClass, bigint>;
} {
  const buckets = new Map<string, RollupBucket>();
  const classBalances: Record<AccountClass, bigint> = { A: 0n, L: 0n, E: 0n, R: 0n, X: 0n };
  for (const row of input.trialBalance.rows) {
    classBalances[row.class] += row.balanceCents;
    const category = resolveCategory(row, input.categoryMap);
    const key = `${row.class}:${category}`;
    const bucket = buckets.get(key) ?? {
      category,
      accountClass: row.class,
      debitCents: 0n,
      creditCents: 0n,
      netBalanceCents: 0n,
      accounts: [],
    };
    bucket.debitCents += row.debitCents;
    bucket.creditCents += row.creditCents;
    bucket.netBalanceCents += row.balanceCents;
    bucket.accounts.push({
      accountNumber: row.accountNumber,
      accountName: row.accountName,
      accountClass: row.class,
      normalSide: row.normal,
      debitCents: row.debitCents.toString(),
      creditCents: row.creditCents.toString(),
      netBalanceCents: row.balanceCents.toString(),
      netBalance: formatCentsDecimal(row.balanceCents),
    });
    buckets.set(key, bucket);
  }
  const sorted = [...buckets.values()].sort((a, b) => a.category.localeCompare(b.category));
  const rollups: TaxCategoryRollup[] = sorted.map((b) => ({
    category: b.category,
    accountClass: b.accountClass,
    debitCents: b.debitCents.toString(),
    creditCents: b.creditCents.toString(),
    netBalanceCents: b.netBalanceCents.toString(),
    netBalance: formatCentsDecimal(b.netBalanceCents),
    accounts: [...b.accounts].sort((a, c) => a.accountNumber.localeCompare(c.accountNumber)),
  }));
  return { rollups, classBalances };
}

function buildAjeSummary(
  input: TaxSummaryInput,
  maxImbalanceCents: bigint,
): TaxSummaryJson['ajeSummary'] {
  let totalDebitCents = 0n;
  let totalCreditCents = 0n;
  const entries: TaxSummaryAjeItem[] = [];
  for (const entry of input.adjustingEntries) {
    const totals = validateBalancedEntry(entry, maxImbalanceCents);
    totalDebitCents += totals.debitCents;
    totalCreditCents += totals.creditCents;
    entries.push({
      entryNo: entry.entryNo,
      date: entry.date,
      memo: entry.memo,
      debitCents: totals.debitCents.toString(),
      creditCents: totals.creditCents.toString(),
      lineCount: entry.lines.length,
    });
  }
  return {
    count: entries.length,
    totalDebitCents: totalDebitCents.toString(),
    totalCreditCents: totalCreditCents.toString(),
    entries,
  };
}

function computeTotals(
  tbTotals: { debitCents: bigint; creditCents: bigint },
  classBalances: Record<AccountClass, bigint>,
): TaxSummaryTotals {
  // Credit-normal classes (L, E, R) have negative net balanceCents; flip sign for positive presentation.
  const totalRevenueCents = -classBalances.R;
  const totalExpenseCents = classBalances.X;
  const netIncomeCents = totalRevenueCents - totalExpenseCents;
  return {
    totalDebitCents: tbTotals.debitCents.toString(),
    totalCreditCents: tbTotals.creditCents.toString(),
    totalAssetsCents: classBalances.A.toString(),
    totalLiabilitiesCents: (-classBalances.L).toString(),
    totalEquityCents: (-classBalances.E).toString(),
    totalRevenueCents: totalRevenueCents.toString(),
    totalExpenseCents: totalExpenseCents.toString(),
    netIncomeCents: netIncomeCents.toString(),
    netIncome: formatCentsDecimal(netIncomeCents),
  };
}

function toCanonicalJson(unsigned: Omit<TaxSummaryJson, 'integrity'>): Json {
  return {
    schemaVersion: unsigned.schemaVersion,
    entity: {
      name: unsigned.entity.name,
      ...(unsigned.entity.entityType === undefined ? {} : { entityType: unsigned.entity.entityType }),
      ...(unsigned.entity.einLast4 === undefined ? {} : { einLast4: unsigned.entity.einLast4 }),
      ...(unsigned.entity.accountingMethod === undefined ? {} : { accountingMethod: unsigned.entity.accountingMethod }),
    },
    taxYear: unsigned.taxYear,
    period: { startDate: unsigned.period.startDate, endDate: unsigned.period.endDate },
    currency: unsigned.currency,
    balanced: unsigned.balanced,
    totals: { ...unsigned.totals },
    rollups: unsigned.rollups.map((r) => ({
      category: r.category,
      accountClass: r.accountClass,
      debitCents: r.debitCents,
      creditCents: r.creditCents,
      netBalanceCents: r.netBalanceCents,
      netBalance: r.netBalance,
      accounts: r.accounts.map((a) => ({ ...a })),
    })),
    ajeSummary: {
      count: unsigned.ajeSummary.count,
      totalDebitCents: unsigned.ajeSummary.totalDebitCents,
      totalCreditCents: unsigned.ajeSummary.totalCreditCents,
      entries: unsigned.ajeSummary.entries.map((e) => ({ ...e })),
    },
  };
}

function hashPayload(unsigned: Omit<TaxSummaryJson, 'integrity'>): string {
  return toHex(sha256(canonicalize(toCanonicalJson(unsigned))));
}

/**
 * Builds a validated, balanced TaxSummaryJson handoff document with a deterministic
 * RFC 8785 + SHA-256 integrity hash.
 */
export function buildTaxSummaryJson(
  input: TaxSummaryInput,
  maxImbalanceCents = 0n,
): TaxSummaryJson {
  assertSafeObjectKeys(input, 'taxSummary');
  if (input.entity.name.trim().length === 0) {
    fail('INVALID_INPUT', 'taxSummary.entity.name must be non-empty');
  }
  if (!Number.isInteger(input.taxYear) || input.taxYear < MIN_TAX_YEAR || input.taxYear > MAX_TAX_YEAR) {
    fail('INVALID_INPUT', `taxYear must be an integer between ${String(MIN_TAX_YEAR)} and ${String(MAX_TAX_YEAR)}`);
  }
  const startDate = isoDate(input.periodStart, 'periodStart');
  const endDate = isoDate(input.periodEnd, 'periodEnd');
  if (startDate > endDate) {
    fail('INVALID_INPUT', 'periodStart must be on or before periodEnd');
  }
  const tbTotals = validateTrialBalance(input.trialBalance, maxImbalanceCents);
  const { rollups, classBalances } = buildRollups(input);
  const ajeSummary = buildAjeSummary(input, maxImbalanceCents);
  const unsigned: Omit<TaxSummaryJson, 'integrity'> = {
    schemaVersion: TAX_SUMMARY_SCHEMA_VERSION,
    entity: input.entity,
    taxYear: input.taxYear,
    period: { startDate, endDate },
    currency: input.currency ?? DEFAULT_CURRENCY,
    balanced: tbTotals.debitCents === tbTotals.creditCents,
    totals: computeTotals(tbTotals, classBalances),
    rollups,
    ajeSummary,
  };
  return {
    ...unsigned,
    integrity: {
      algorithm: 'sha256',
      canonicalization: 'rfc8785',
      sha256: hashPayload(unsigned),
    },
  };
}

/** Verifies that a TaxSummaryJson document's SHA-256 integrity seal matches its canonical content. */
export function verifyTaxSummaryIntegrity(doc: TaxSummaryJson): boolean {
  assertSafeObjectKeys(doc, 'taxSummaryDoc');
  const { integrity, ...unsigned } = doc;
  const expected = hashPayload(unsigned);
  return integrity.sha256 === expected;
}

/** Serializes a validated TaxSummaryJson into an ExportOutput envelope. */
export function exportTaxSummaryJson(
  input: TaxSummaryInput,
  maxImbalanceCents = 0n,
): ExportOutput {
  const doc = buildTaxSummaryJson(input, maxImbalanceCents);
  return {
    format: 'tax-summary-json',
    type: 'tax-summary',
    mimeType: JSON_MIME,
    extension: JSON_EXT,
    content: `${JSON.stringify(doc, null, JSON_INDENT)}\n`,
    recordCount: doc.rollups.length,
    balanced: doc.balanced,
    totalDebitCents: BigInt(doc.totals.totalDebitCents),
    totalCreditCents: BigInt(doc.totals.totalCreditCents),
  };
}
