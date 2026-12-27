/**
 * Builds a sovereign.tax-handoff.v1 contract from live books for CLI and UI exporters.
 */
import { Books, buildBookToTaxBridge, buildIncomeStatement, buildSixColumnTrialBalance } from '../core/index.ts';
import { exportTaxHandoffJson } from './tax-handoff.ts';
import type { ExportOutput } from './types.ts';
import type { WorkspaceTier } from '../templates/coa-templates.ts';

/** Options for exporting a tax-handoff document from open books. */
export interface BooksTaxHandoffOptions {
  readonly taxYear?: number;
  readonly tier?: WorkspaceTier;
  readonly generatedAt?: string;
}

function yearBounds(taxYear: number): { from: string; to: string } {
  return { from: `${String(taxYear)}-01-01`, to: `${String(taxYear)}-12-31` };
}

/** Exports canonical tax-handoff JSON, including schemaVersion and structured trial-balance rows. */
export function exportBooksTaxHandoff(books: Books, options: BooksTaxHandoffOptions = {}): ExportOutput {
  const taxYear = options.taxYear ?? new Date().getUTCFullYear();
  const status = books.status();
  const tb = books.periodTrialBalance(yearBounds(taxYear));
  const six = buildSixColumnTrialBalance(tb, []);
  const pnl = buildIncomeStatement(tb);
  return exportTaxHandoffJson({
    tier: options.tier ?? 'business',
    entity: { name: status.name, accountingMethod: 'accrual' },
    taxYear,
    generatedAt: options.generatedAt ?? new Date().toISOString(),
    booksHeadHash: status.head.hash,
    sixColumnTrialBalance: six,
    bookToTaxBridge: buildBookToTaxBridge(pnl.netIncomeCents, []),
    taxLineMappings: [],
    vendor1099Summary: [],
    sourceProvenance: books.sources().map((s) => ({
      source: s.displayNo,
      sha256: s.sha256,
      bytes: s.bytes,
      originalName: s.originalName,
      mediaType: s.mediaType,
    })),
  });
}
