/**
 * Optional close packet carried on sovereign.tax-handoff.v1 so Tax Prep can start
 * from the closed books. All v1 fields stay in place; this object is additive.
 */
import type { Books } from '../core/books.ts';
import { formatMoney } from '../core/money.ts';
import { loadCloseRegister, type CloseRegister } from '../close/register.ts';
import { vendor1099Summary } from '../close/workpapers.ts';

export const TAX_HANDOFF_CLOSE_CONTRACT = 'sovereign.tax-handoff.close.v1' as const;

/** One Schedule L line in decimal dollars and integer cents. */
export interface TaxHandoffScheduleLRow {
  readonly accountCode: string;
  readonly name: string;
  readonly class: string;
  readonly amount: string;
  readonly amountCents: number;
}

/** Additive close packet for Tax Prep. */
export interface TaxHandoffClosePacket {
  readonly contract: typeof TAX_HANDOFF_CLOSE_CONTRACT;
  readonly scheduleL: {
    readonly beginning: readonly TaxHandoffScheduleLRow[];
    readonly ending: readonly TaxHandoffScheduleLRow[];
  };
  readonly openingBalances: readonly { readonly account: string; readonly name: string; readonly amount: string }[];
  readonly priorYearTakeover: CloseRegister['takeover'];
  readonly officerCompensation: string;
  readonly wages: string;
  readonly nondeductibleExpenses: string;
  readonly distributions: string;
  readonly fixedAssets: CloseRegister['assets'];
  readonly loans: CloseRegister['loans'];
  readonly vendor1099: readonly {
    readonly vendorId: string;
    readonly vendorName: string;
    readonly totalPaid: string;
    readonly reportable1099: boolean;
    readonly w9OnFile: boolean;
    readonly form: string;
  }[];
  readonly propertyClasses: readonly { readonly proposalId: number; readonly className: string }[];
  readonly unparsedSources: readonly { readonly filename: string; readonly status: string; readonly message: string }[];
}

function money(cents: bigint): string {
  return formatMoney(cents, { grouping: false });
}

function centsNumber(cents: bigint): number {
  const n = Number(cents);
  return Number.isSafeInteger(n) ? n : 0;
}

function scheduleL(books: Books, asOf: string): TaxHandoffScheduleLRow[] {
  return books.trialBalance({ asOf }).rows
    .filter((r) => r.class === 'A' || r.class === 'L' || r.class === 'E')
    .map((r) => ({
      accountCode: r.account,
      name: r.name,
      class: r.class,
      amount: money(r.balanceCents),
      amountCents: centsNumber(r.balanceCents),
    }));
}

function yearActivity(books: Books, taxYear: number, pred: (name: string) => boolean): bigint {
  const tb = books.periodTrialBalance({ from: `${String(taxYear)}-01-01`, to: `${String(taxYear)}-12-31` });
  return tb.rows.filter((r) => pred(r.name.toLowerCase())).reduce((acc, r) => acc + (r.balanceCents < 0n ? -r.balanceCents : r.balanceCents), 0n);
}

/** Build the additive close packet from live books and the sidecar register. */
export function buildTaxHandoffClosePacket(books: Books, taxYear: number): TaxHandoffClosePacket {
  const register = loadCloseRegister(books.path);
  const vendors = vendor1099Summary(register, taxYear);
  return {
    contract: TAX_HANDOFF_CLOSE_CONTRACT,
    scheduleL: {
      beginning: scheduleL(books, `${String(taxYear - 1)}-12-31`),
      ending: scheduleL(books, `${String(taxYear)}-12-31`),
    },
    openingBalances: register.openingLines.map((l) => ({ account: l.account, name: l.name, amount: money(BigInt(l.cents)) })),
    priorYearTakeover: register.takeover,
    officerCompensation: money(yearActivity(books, taxYear, (n) => n.includes('officer'))),
    wages: money(yearActivity(books, taxYear, (n) => n.includes('wage') || n.includes('salar'))),
    nondeductibleExpenses: money(yearActivity(books, taxYear, (n) => n.includes('entertain') || n.includes('penalt') || n.includes('nondeduct'))),
    distributions: money(yearActivity(books, taxYear, (n) => n.includes('distribution') || n.includes('draw'))),
    fixedAssets: register.assets,
    loans: register.loans,
    vendor1099: vendors.map((v) => ({
      vendorId: v.vendorId,
      vendorName: v.vendorName,
      totalPaid: money(v.totalPaidCents),
      reportable1099: v.reportable1099,
      w9OnFile: v.w9OnFile,
      form: v.form,
    })),
    propertyClasses: register.classTags,
    unparsedSources: register.intake.filter((i) => i.status === 'unparsed' || i.status === 'error' || i.status === 'stored').map((i) => ({
      filename: i.filename, status: i.status, message: i.message,
    })),
  };
}
