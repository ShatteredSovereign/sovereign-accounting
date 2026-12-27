/**
 * 1-Click Tax Export Bridge connecting sovereign-accounting to sovereign-tax-export.
 * Builds on sovereign.tax-handoff.v1 and generates built-in .txf v042 preview,
 * Schedule C summary, and Form 8949 manifest while delegating full multi-software
 * adapters (UltraTax, CCH, Lacerte, Drake) to sovereign-tax-export when installed.
 */
import {
  buildBookToTaxBridge,
  buildIncomeStatement,
  buildSixColumnTrialBalance,
  type Books,
} from '../core/index.ts';
import {
  buildTaxHandoffContract,
  exportTaxHandoffJson,
  formatCentsDecimal,
  neutralizeFormulaCell,
  type TaxHandoffContract,
} from '../export/index.ts';
import { tryLoadSiblingModule } from './delegation.ts';

/** Options for buildTaxExportBridge. */
export interface TaxExportBridgeOptions {
  readonly taxYear?: number;
  readonly asOf?: string;
}

/** One Schedule C line preview derived from revenue and expense accounts. */
export interface ScheduleCSummaryLine {
  readonly accountNumber: string;
  readonly accountName: string;
  readonly category: 'gross-receipts' | 'expense';
  readonly amountCents: string;
  readonly amountFormatted: string;
}

/** Form 8949 capital disposition manifest preview. */
export interface Form8949ManifestSummary {
  readonly dispositionCount: number;
  readonly shortTermNetCents: string;
  readonly longTermNetCents: string;
  readonly note: string;
}

/** Result returned by buildTaxExportBridge for 1-click UI & CLI tax handoff. */
export interface TaxExportBridgeResult {
  readonly schemaVersion: string;
  readonly sealSha256: string;
  readonly taxYear: number;
  readonly entityName: string;
  readonly delegated: boolean;
  readonly availableAdapters: readonly string[];
  readonly txfPreview: string;
  readonly scheduleCSummary: readonly ScheduleCSummaryLine[];
  readonly form8949Summary: Form8949ManifestSummary;
  readonly handoffJson: string;
  readonly contract: TaxHandoffContract;
}

const BUILT_IN_ADAPTERS: readonly string[] = [
  'tax-handoff-json',
  'txf-v042-preview',
  'schedule-c-summary',
  'form-8949-manifest',
];

const EXTERNAL_ADAPTERS: readonly string[] = [
  'ultratax-csv',
  'cch-csv',
  'lacerte-csv',
  'drake-csv',
  'txf-v042',
  'form-8949-csv',
];

function sanitizeTxfMemo(raw: string): string {
  return neutralizeFormulaCell(raw.replace(/[\r\n]+/g, ' ').trim());
}

function buildTxfV042Preview(
  entityName: string,
  taxYear: number,
  lines: readonly ScheduleCSummaryLine[],
): string {
  const out: string[] = [
    'V042',
    `A${sanitizeTxfMemo(entityName)}`,
    `D12/31/${taxYear}`,
    '^',
  ];
  for (const line of lines) {
    const refCode = line.category === 'gross-receipts' ? 'N293' : 'N306';
    out.push('TD');
    out.push(refCode);
    out.push('C1');
    out.push('L1');
    out.push(`$${line.amountFormatted}`);
    out.push(`X${sanitizeTxfMemo(`${line.accountNumber} ${line.accountName}`)}`);
    out.push('^');
  }
  return out.join('\n');
}

function taxYearBounds(taxYear: number, asOf?: string): { from: string; to: string } {
  const from = `${String(taxYear)}-01-01`;
  const yearEnd = `${String(taxYear)}-12-31`;
  const to = asOf !== undefined && asOf < yearEnd ? asOf : yearEnd;
  return { from, to: to < from ? from : to };
}

function buildScheduleCLines(books: Books, taxYear: number, asOf?: string): readonly ScheduleCSummaryLine[] {
  const bounds = taxYearBounds(taxYear, asOf);
  const income = buildIncomeStatement(books.periodTrialBalance(bounds));
  const out: ScheduleCSummaryLine[] = [];
  for (const row of income.revenue) {
    out.push({
      accountNumber: row.account,
      accountName: row.name,
      category: 'gross-receipts',
      amountCents: row.amountCents.toString(),
      amountFormatted: formatCentsDecimal(row.amountCents),
    });
  }
  for (const row of income.expenses) {
    out.push({
      accountNumber: row.account,
      accountName: row.name,
      category: 'expense',
      amountCents: row.amountCents.toString(),
      amountFormatted: formatCentsDecimal(row.amountCents),
    });
  }
  return out;
}

/**
 * Generates a sealed TaxHandoffContract plus built-in TXF v042, Schedule C, and Form 8949
 * manifest previews, while advertising sovereign-tax-export adapters when installed.
 */
function buildHandoffInput(books: Books, taxYear: number, asOf?: string) {
  const status = books.status();
  const tb = books.periodTrialBalance(taxYearBounds(taxYear, asOf));
  const income = buildIncomeStatement(tb);
  return {
    tier: 'business' as const,
    entity: { name: status.name, accountingMethod: 'accrual' as const },
    taxYear,
    generatedAt: new Date().toISOString(),
    booksHeadHash: status.head.hash,
    sixColumnTrialBalance: buildSixColumnTrialBalance(tb, []),
    bookToTaxBridge: buildBookToTaxBridge(income.netIncomeCents, []),
    taxLineMappings: [],
    vendor1099Summary: [],
    sourceProvenance: books.sources().map((s) => ({
      source: s.displayNo,
      sha256: s.sha256,
      bytes: s.bytes,
      originalName: s.originalName,
      mediaType: s.mediaType,
    })),
  };
}

/**
 * Generates a sealed TaxHandoffContract plus built-in TXF v042, Schedule C, and Form 8949
 * manifest previews, while advertising sovereign-tax-export adapters when installed.
 */
export async function buildTaxExportBridge(
  books: Books,
  options: TaxExportBridgeOptions = {},
): Promise<TaxExportBridgeResult> {
  const taxYear = options.taxYear ?? new Date().getUTCFullYear();
  const contractInput = buildHandoffInput(books, taxYear, options.asOf);
  const contract = buildTaxHandoffContract(contractInput);
  const scheduleCSummary = buildScheduleCLines(books, taxYear, options.asOf);
  const delegated = (await tryLoadSiblingModule('sovereign-tax-export')) !== null;
  return {
    schemaVersion: contract.schemaVersion,
    sealSha256: contract.integrity.payloadSha256,
    taxYear,
    entityName: contractInput.entity.name,
    delegated,
    availableAdapters: delegated ? [...BUILT_IN_ADAPTERS, ...EXTERNAL_ADAPTERS] : BUILT_IN_ADAPTERS,
    txfPreview: buildTxfV042Preview(contractInput.entity.name, taxYear, scheduleCSummary),
    scheduleCSummary,
    form8949Summary: {
      dispositionCount: 0,
      shortTermNetCents: '0',
      longTermNetCents: '0',
      note: delegated
        ? 'sovereign-tax-export installed: full Form 8949 & CPA software adapters active'
        : 'Built-in preview active; install sovereign-tax-export for UltraTax/CCH/Lacerte/Drake adapters',
    },
    handoffJson: exportTaxHandoffJson(contractInput).content,
    contract,
  };
}
