/**
 * Artifact generators (bookkeeping exports, tax-handoff, proforma, signoffs) for P4 audit bundles.
 */
import type { Books } from '../core/books.ts';
import { buildBookToTaxBridge, buildIncomeStatement, buildSixColumnTrialBalance } from '../core/financial-statements.ts';
import {
  exportBookkeeping,
  exportTaxHandoffJson,
  extractBooksExportDataset,
  taxHandoffEntityFromProfile,
  taxHandoffIdentityFromProfile,
  type ExportDocumentType,
  type ExportFormat,
} from '../export/index.ts';
import { discoverEntityProfile } from '../profile/index.ts';
import { buildProformaPackage } from '../firm/proforma.ts';
import type { WorkspaceTier } from '../templates/coa-templates.ts';

interface BookkeepingExportSpec {
  readonly format: ExportFormat;
  readonly docType: ExportDocumentType;
  readonly relPath: string;
}

const BOOKKEEPING_SPECS: readonly BookkeepingExportSpec[] = [
  { format: 'qbd-iif', docType: 'coa', relPath: 'exports/qbd-iif/coa.iif' },
  { format: 'qbd-iif', docType: 'aje', relPath: 'exports/qbd-iif/aje.iif' },
  { format: 'qbo-csv', docType: 'coa', relPath: 'exports/qbo-csv/coa.csv' },
  { format: 'qbo-csv', docType: 'tb', relPath: 'exports/qbo-csv/tb.csv' },
  { format: 'qbo-csv', docType: 'aje', relPath: 'exports/qbo-csv/aje.csv' },
  { format: 'xero-csv', docType: 'coa', relPath: 'exports/xero-csv/coa.csv' },
  { format: 'xero-csv', docType: 'aje', relPath: 'exports/xero-csv/aje.csv' },
  { format: 'wave-csv', docType: 'coa', relPath: 'exports/wave-csv/coa.csv' },
  { format: 'wave-csv', docType: 'tb', relPath: 'exports/wave-csv/tb.csv' },
  { format: 'wave-csv', docType: 'aje', relPath: 'exports/wave-csv/aje.csv' },
  { format: 'freshbooks-csv', docType: 'coa', relPath: 'exports/freshbooks-csv/coa.csv' },
  { format: 'freshbooks-csv', docType: 'tb', relPath: 'exports/freshbooks-csv/tb.csv' },
  { format: 'freshbooks-csv', docType: 'aje', relPath: 'exports/freshbooks-csv/aje.csv' },
];

/** Renders all five bookkeeping format export files for an audit bundle. */
export function renderBookkeepingArtifacts(
  books: Books,
  asOf: string | undefined,
): readonly { readonly path: string; readonly content: string }[] {
  const dataset = extractBooksExportDataset(books, asOf === undefined ? {} : { asOf });
  return BOOKKEEPING_SPECS.map((spec) => ({
    path: spec.relPath,
    content: exportBookkeeping({ format: spec.format, type: spec.docType, dataset }).content,
  }));
}

/** Builds canonical sovereign.tax-handoff.v1 and sovereign.proforma.v1 JSON artifacts. */
export function renderContractArtifacts(input: {
  readonly books: Books;
  readonly taxYear: number;
  readonly tier: WorkspaceTier;
  readonly generatedAt: string;
  readonly asOf: string | undefined;
}): { readonly taxHandoffJson: string; readonly proformaJson: string } {
  const status = input.books.status();
  const tb = input.books.trialBalance(input.asOf === undefined ? {} : { asOf: input.asOf });
  const sixCol = buildSixColumnTrialBalance(tb, []);
  const bridge = buildBookToTaxBridge(buildIncomeStatement(tb).netIncomeCents, []);
  const provenance = input.books.sources().map((s) => ({
    source: s.displayNo,
    sha256: s.sha256,
    bytes: s.bytes,
    originalName: s.originalName,
    mediaType: s.mediaType,
  }));
  const profile = discoverEntityProfile(input.books.dir);
  const taxHandoffJson = exportTaxHandoffJson({
    tier: input.tier,
    entity: profile === null ? { name: status.name } : taxHandoffEntityFromProfile(profile, status.name),
    taxYear: input.taxYear,
    generatedAt: input.generatedAt,
    booksHeadHash: status.head.hash,
    sixColumnTrialBalance: sixCol,
    bookToTaxBridge: bridge,
    taxLineMappings: [],
    vendor1099Summary: [],
    sourceProvenance: provenance,
    ...(profile === null ? {} : taxHandoffIdentityFromProfile(profile)),
  }).content;
  const proforma = buildProformaPackage({
    clientId: status.name.toLowerCase().replace(/[^a-z0-9]+/g, '-') || 'client',
    clientName: status.name,
    tier: input.tier,
    priorYear: input.taxYear,
    generatedAt: input.generatedAt,
    booksHeadHash: status.head.hash,
    accounts: tb.rows.map((r) => ({
      account: r.account,
      name: r.name,
      class: r.class,
      priorBalanceCents: r.balanceCents,
      fsGroup: r.class,
      taxLine: '',
      leadSheetRef: '',
    })),
    payerShells: [],
    recurringAjeTemplates: [],
    carryforwardSchedules: [],
    leadSheets: [],
  });
  return { taxHandoffJson, proformaJson: JSON.stringify(proforma, null, 2) };
}

/** Builds JSON listing registered actors and Ed25519 sign-off certificates. */
export function renderSignoffsJson(books: Books): string {
  const actors = books.actors().map((a) => ({
    handle: a.handle,
    kind: a.kind,
    displayName: a.displayName,
    hasKey: a.hasKey,
  }));
  const certificates = books.proposals('all').flatMap((p) =>
    books.signoffs(`proposal:${String(p.id)}`).map((s) => ({
      subject: s.subject,
      proposalHash: p.contentHash,
      signer: s.signer,
      role: s.role,
      statement: s.statement,
      signedAt: s.signedAt,
      current: s.current,
      signed: s.signed,
      headHash: s.headHash,
    })),
  );
  return JSON.stringify({ actors, certificates }, null, 2);
}
