/**
 * Builds a sovereign.tax-handoff.v1 contract from live books for CLI and UI exporters.
 */
import { Books, buildBookToTaxBridge, buildIncomeStatement, buildSixColumnTrialBalance, parseMoney } from '../core/index.ts';
import { discoverEntityProfile } from '../profile/index.ts';
import { taxHandoffEntityFromProfile, taxHandoffIdentityFromProfile } from './handoff-identity.ts';
import { exportTaxHandoffJson } from './tax-handoff.ts';
import type { TaxHandoffInput } from './tax-handoff.ts';
import { buildTaxHandoffClosePacket } from './tax-handoff-close.ts';
import type { ExportOutput, TaxSummaryEntity } from './types.ts';
import type { WorkspaceTier } from '../templates/coa-templates.ts';

/** Options for exporting a tax-handoff document from open books. */
export interface BooksTaxHandoffOptions {
  readonly taxYear?: number;
  readonly tier?: WorkspaceTier;
  readonly generatedAt?: string;
  readonly entityProfilePath?: string;
}

function yearBounds(taxYear: number): { from: string; to: string } {
  return { from: `${String(taxYear)}-01-01`, to: `${String(taxYear)}-12-31` };
}

function identitySlice(
  books: Books,
  fallbackName: string,
  explicitPath: string | undefined,
): Pick<TaxHandoffInput, 'entity' | 'entityType' | 'legalName' | 'taxIds' | 'ein' | 'address'> {
  const profile = discoverEntityProfile(books.dir, explicitPath);
  if (profile === null) {
    const entity: TaxSummaryEntity = { name: fallbackName, accountingMethod: 'accrual' };
    return { entity };
  }
  return { entity: taxHandoffEntityFromProfile(profile, fallbackName), ...taxHandoffIdentityFromProfile(profile) };
}

/** Exports canonical tax-handoff JSON, including schemaVersion and structured trial-balance rows. */
export function exportBooksTaxHandoff(books: Books, options: BooksTaxHandoffOptions = {}): ExportOutput {
  const taxYear = options.taxYear ?? new Date().getUTCFullYear();
  const status = books.status();
  const tb = books.periodTrialBalance(yearBounds(taxYear));
  const six = buildSixColumnTrialBalance(tb, []);
  const pnl = buildIncomeStatement(tb);
  const closePacket = buildTaxHandoffClosePacket(books, taxYear);
  return exportTaxHandoffJson({
    tier: options.tier ?? 'business',
    ...identitySlice(books, status.name, options.entityProfilePath),
    taxYear,
    generatedAt: options.generatedAt ?? new Date().toISOString(),
    booksHeadHash: status.head.hash,
    sixColumnTrialBalance: six,
    bookToTaxBridge: buildBookToTaxBridge(pnl.netIncomeCents, []),
    taxLineMappings: [],
    vendor1099Summary: closePacket.vendor1099.map((v) => ({
      vendorId: v.vendorId,
      vendorName: v.vendorName,
      totalPaidCents: parseMoney(v.totalPaid),
      paymentCount: 1,
      reportable1099: v.reportable1099,
    })),
    closePacket,
    sourceProvenance: books.sources().map((s) => ({
      source: s.displayNo,
      sha256: s.sha256,
      bytes: s.bytes,
      originalName: s.originalName,
      mediaType: s.mediaType,
    })),
  });
}
