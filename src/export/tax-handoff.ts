/**
 * Versioned, deterministic Tax Handoff Export Contract (sovereign.tax-handoff.v1).
 * Exposes the 6-column CPA Trial Balance, Book-to-Tax M-1/M-3 bridge, tax-line mappings,
 * 1099 vendor summary, carryforward parity gate, and cell-to-source SHA-256 provenance so
 * sovereign-tax-export or a future sibling tax-prep app can consume it directly without
 * embedding final tax-return preparation inside sovereign-accounting.
 */
import { canonicalize, type Json } from '../core/canonical.ts';
import { fail } from '../core/errors.ts';
import type {
  BookToTaxBridge,
  SixColumnTrialBalance,
  Vendor1099Summary,
} from '../core/financial-statements.ts';
import { sha256, toHex } from '../core/hash.ts';
import { formatMoney } from '../core/money.ts';
import type { CarryforwardParityReport } from '../core/reconciliation.ts';
import type { WorkspaceTier } from '../templates/coa-templates.ts';
import type { TaxHandoffAddress, TaxHandoffIdentityFields } from './handoff-identity.ts';
import type { TaxHandoffClosePacket } from './tax-handoff-close.ts';
import type { ExportOutput, TaxSummaryEntity } from './types.ts';

/** Versioned schema identifier for the canonical tax-handoff contract. */
export const TAX_HANDOFF_SCHEMA_VERSION = 'sovereign.tax-handoff.v1' as const;

/** Cell-to-source document provenance entry bound by SHA-256. */
export interface SourceProvenanceRef {
  readonly source: string;
  readonly sha256: string;
  readonly bytes: number;
  readonly originalName: string;
  readonly mediaType: string;
}

/** Compact checklist sign-off summary carried into sovereign.tax-handoff.v1. */
export interface TaxHandoffChecklistItem {
  readonly id: string;
  readonly title: string;
  readonly citation: string;
  readonly triggered: boolean;
  readonly answer: 'yes' | 'no' | 'na' | 'needs-client-info' | null;
  readonly preparer: string | null;
  readonly reviewer: string | null;
}

/** Account-to-tax-line mapping entry (e.g. Schedule C Line 11, Schedule A SALT, Form 1120-S Line 7). */
export interface TaxLineMapping {
  readonly account: string;
  readonly taxLine: string;
}

/** Input required to build a canonical TaxHandoffContract v1 document. */
export interface TaxHandoffInput {
  readonly tier: WorkspaceTier;
  readonly entity: TaxSummaryEntity;
  readonly taxYear: number;
  readonly generatedAt: string;
  readonly booksHeadHash: string;
  readonly sixColumnTrialBalance: SixColumnTrialBalance;
  readonly bookToTaxBridge: BookToTaxBridge;
  readonly taxLineMappings: readonly TaxLineMapping[];
  readonly vendor1099Summary: readonly Vendor1099Summary[];
  readonly carryforwardParity?: CarryforwardParityReport;
  readonly sourceProvenance: readonly SourceProvenanceRef[];
  readonly checklistSignoffs?: readonly TaxHandoffChecklistItem[];
  readonly entityType?: string;
  readonly legalName?: string;
  readonly taxIds?: TaxHandoffIdentityFields['taxIds'];
  readonly ein?: string;
  readonly address?: TaxHandoffAddress;
  readonly closePacket?: TaxHandoffClosePacket;
}

/** Serialized 6-column trial balance row in decimal strings plus numeric cents for Tax/Workpapers. */
export interface SerializedSixColumnRow {
  readonly account: string;
  readonly accountCode: string;
  readonly name: string;
  readonly class: string;
  readonly unadjusted: string;
  readonly aje: string;
  readonly rje: string;
  readonly tje: string;
  readonly adjusted: string;
  readonly tax: string;
  readonly unadjustedCents: number;
  readonly adjustedCents: number;
  readonly taxCents: number;
}

/** Compact trial-balance row consumed by downstream Tax Prep and Workpapers. */
export interface TaxHandoffTrialBalanceRow {
  readonly accountCode: string;
  readonly name: string;
  readonly class: string;
  readonly debitCents: number;
  readonly creditCents: number;
  readonly balanceCents: number;
}

/** Complete versioned Tax Handoff JSON contract with RFC 8785 canonical SHA-256 digest. */
export interface TaxHandoffContract {
  readonly schemaVersion: typeof TAX_HANDOFF_SCHEMA_VERSION;
  readonly tier: WorkspaceTier;
  readonly entity: TaxSummaryEntity;
  readonly taxYear: number;
  readonly generatedAt: string;
  readonly booksHeadHash: string;
  readonly sixColumnTrialBalance: {
    readonly asOf: string | null;
    readonly unadjustedBalanced: boolean;
    readonly adjustedBalanced: boolean;
    readonly taxBalanced: boolean;
    readonly rows: readonly SerializedSixColumnRow[];
  };
  readonly trialBalance: readonly TaxHandoffTrialBalanceRow[];
  readonly bookToTaxBridge: {
    readonly bookNetIncome: string;
    readonly totalPermanent: string;
    readonly totalTemporary: string;
    readonly taxableIncome: string;
    readonly permanentItems: readonly { readonly code: string; readonly description: string; readonly amount: string }[];
    readonly temporaryItems: readonly { readonly code: string; readonly description: string; readonly amount: string }[];
  };
  readonly taxLineMappings: readonly TaxLineMapping[];
  readonly vendor1099Summary: readonly {
    readonly vendorId: string;
    readonly vendorName: string;
    readonly totalPaid: string;
    readonly paymentCount: number;
    readonly reportable1099: boolean;
  }[];
  readonly carryforwardParity: {
    readonly priorYear: number;
    readonly nextYear: number;
    readonly passed: boolean;
    readonly mismatchCount: number;
  } | null;
  readonly sourceProvenance: readonly SourceProvenanceRef[];
  readonly checklistSignoffs?: readonly TaxHandoffChecklistItem[];
  readonly entityType?: string;
  readonly legalName?: string;
  readonly taxIds?: TaxHandoffIdentityFields['taxIds'];
  readonly ein?: string;
  readonly address?: TaxHandoffAddress;
  readonly closePacket?: TaxHandoffClosePacket;
  readonly integrity: {
    readonly algorithm: 'rfc8785-sha256';
    readonly payloadSha256: string;
  };
}

function moneyStr(cents: bigint): string {
  return formatMoney(cents, { grouping: false });
}

function centsNumber(cents: bigint): number {
  const n = Number(cents);
  if (!Number.isSafeInteger(n)) fail('INVALID_INPUT', 'trial balance cents exceed JSON safe integer range');
  return n;
}

function computePayloadDigest(body: Omit<TaxHandoffContract, 'integrity'>): string {
  const canonical = canonicalize(JSON.parse(JSON.stringify(body)) as Json);
  return toHex(sha256(canonical));
}

function serializeSixColumn(tb: SixColumnTrialBalance): TaxHandoffContract['sixColumnTrialBalance'] {
  if (!tb.unadjustedBalanced || !tb.adjustedBalanced || !tb.taxBalanced) {
    fail('UNBALANCED', 'cannot export tax handoff: 6-column trial balance is not balanced across all columns');
  }
  return {
    asOf: tb.asOf,
    unadjustedBalanced: tb.unadjustedBalanced,
    adjustedBalanced: tb.adjustedBalanced,
    taxBalanced: tb.taxBalanced,
    rows: tb.rows.map((r) => ({
      account: r.account,
      accountCode: r.account,
      name: r.name,
      class: r.class,
      unadjusted: moneyStr(r.unadjustedCents),
      aje: moneyStr(r.ajeCents),
      rje: moneyStr(r.rjeCents),
      tje: moneyStr(r.tjeCents),
      adjusted: moneyStr(r.adjustedCents),
      tax: moneyStr(r.taxCents),
      unadjustedCents: centsNumber(r.unadjustedCents),
      adjustedCents: centsNumber(r.adjustedCents),
      taxCents: centsNumber(r.taxCents),
    })),
  };
}

function serializeTrialBalanceRows(tb: SixColumnTrialBalance): readonly TaxHandoffTrialBalanceRow[] {
  return tb.rows.map((r) => ({
    accountCode: r.account,
    name: r.name,
    class: r.class,
    debitCents: centsNumber(r.taxCents > 0n ? r.taxCents : 0n),
    creditCents: centsNumber(r.taxCents < 0n ? -r.taxCents : 0n),
    balanceCents: centsNumber(r.taxCents),
  }));
}

function serializeBridge(bridge: BookToTaxBridge): TaxHandoffContract['bookToTaxBridge'] {
  return {
    bookNetIncome: moneyStr(bridge.bookNetIncomeCents),
    totalPermanent: moneyStr(bridge.totalPermanentCents),
    totalTemporary: moneyStr(bridge.totalTemporaryCents),
    taxableIncome: moneyStr(bridge.taxableIncomeCents),
    permanentItems: bridge.permanentItems.map((i) => ({
      code: i.code,
      description: i.description,
      amount: moneyStr(i.amountCents),
    })),
    temporaryItems: bridge.temporaryItems.map((i) => ({
      code: i.code,
      description: i.description,
      amount: moneyStr(i.amountCents),
    })),
  };
}

function optionalIdentity(input: TaxHandoffInput): Pick<TaxHandoffContract, 'entityType' | 'legalName' | 'taxIds' | 'ein' | 'address'> {
  const ein = input.ein ?? input.taxIds?.ein;
  return {
    ...(input.entityType === undefined ? {} : { entityType: input.entityType }),
    ...(input.legalName === undefined ? {} : { legalName: input.legalName }),
    ...(input.taxIds === undefined ? {} : { taxIds: input.taxIds }),
    ...(ein === undefined || ein.trim() === '' ? {} : { ein: ein.trim() }),
    ...(input.address === undefined ? {} : { address: input.address }),
  };
}

function serializeCarryforward(
  cf: CarryforwardParityReport | undefined,
): TaxHandoffContract['carryforwardParity'] {
  if (cf === undefined) return null;
  if (!cf.passed) {
    fail('UNBALANCED', 'cannot export tax handoff: year-end carryforward parity gate failed');
  }
  return {
    priorYear: cf.priorYear,
    nextYear: cf.nextYear,
    passed: cf.passed,
    mismatchCount: cf.mismatches.length,
  };
}

/** Build a deterministic, integrity-hashed TaxHandoffContract v1 object. */
export function buildTaxHandoffContract(input: TaxHandoffInput): TaxHandoffContract {
  const carryforwardParity = serializeCarryforward(input.carryforwardParity);
  const body: Omit<TaxHandoffContract, 'integrity'> = {
    schemaVersion: TAX_HANDOFF_SCHEMA_VERSION,
    tier: input.tier,
    entity: input.entity,
    taxYear: input.taxYear,
    generatedAt: input.generatedAt,
    booksHeadHash: input.booksHeadHash,
    sixColumnTrialBalance: serializeSixColumn(input.sixColumnTrialBalance),
    trialBalance: serializeTrialBalanceRows(input.sixColumnTrialBalance),
    bookToTaxBridge: serializeBridge(input.bookToTaxBridge),
    taxLineMappings: [...input.taxLineMappings].sort((a, b) => a.account.localeCompare(b.account)),
    vendor1099Summary: input.vendor1099Summary.map((v) => ({
      vendorId: v.vendorId,
      vendorName: v.vendorName,
      totalPaid: moneyStr(v.totalPaidCents),
      paymentCount: v.paymentCount,
      reportable1099: v.reportable1099,
    })),
    carryforwardParity,
    sourceProvenance: [...input.sourceProvenance].sort((a, b) => a.source.localeCompare(b.source)),
    ...(input.checklistSignoffs === undefined ? {} : { checklistSignoffs: input.checklistSignoffs }),
    ...optionalIdentity(input),
    ...(input.closePacket === undefined ? {} : { closePacket: input.closePacket }),
  };
  return {
    ...body,
    integrity: {
      algorithm: 'rfc8785-sha256',
      payloadSha256: computePayloadDigest(body),
    },
  };
}

/** Verify the RFC 8785 canonical SHA-256 digest of a TaxHandoffContract. */
export function verifyTaxHandoffIntegrity(contract: TaxHandoffContract): boolean {
  const { integrity, ...body } = contract;
  return computePayloadDigest(body) === integrity.payloadSha256;
}

/** Export a TaxHandoffContract v1 as formatted JSON inside an ExportOutput envelope. */
export function exportTaxHandoffJson(input: TaxHandoffInput): ExportOutput {
  const contract = buildTaxHandoffContract(input);
  const content = JSON.stringify(contract, null, 2) + '\n';
  const debitSum = input.sixColumnTrialBalance.rows
    .filter((r) => r.taxCents > 0n)
    .reduce((acc, r) => acc + r.taxCents, 0n);
  const creditSum = input.sixColumnTrialBalance.rows
    .filter((r) => r.taxCents < 0n)
    .reduce((acc, r) => acc + -r.taxCents, 0n);
  return {
    format: 'tax-summary-json',
    type: 'tax-summary',
    mimeType: 'application/json',
    extension: '.json',
    content,
    recordCount: contract.sixColumnTrialBalance.rows.length,
    balanced: contract.sixColumnTrialBalance.taxBalanced,
    totalDebitCents: debitSum,
    totalCreditCents: creditSum,
  };
}
