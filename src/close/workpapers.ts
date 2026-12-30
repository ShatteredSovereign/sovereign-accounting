/**
 * Close workpaper actions: opening balances, payout gross-up, depreciation,
 * disposals, loan splits, and 1099 summaries. Every books write is a proposal
 * that a person still reviews. The sidecar register never rewrites books.sqlite
 * on open.
 */
import { Books, formatMoney, meets1099Threshold, type EntryDraft } from '../core/index.ts';
import { fail } from '../core/errors.ts';
import { addNoteSource } from '../recode/index.ts';
import { parsePayoutCsv, type PayoutRow } from '../intake/payout-csv.ts';
import { parseVendorRosterCsv } from '../intake/vendor-roster.ts';
import {
  computeAssetDisposal,
  computeDepreciationSchedule,
  computeLoanAmortization,
  type DepreciationMethod,
} from '../schedules/index.ts';
import { parseDollarInput, parseDollarOrZero } from './money-input.ts';
import {
  loadCloseRegister,
  saveCloseRegister,
  type CloseFixedAsset,
  type CloseLoan,
  type CloseRegister,
  type CloseVendor,
} from './register.ts';

function firstHuman(books: Books): string {
  const human = books.actors().find((a) => a.kind === 'human');
  if (human !== undefined) return human.handle;
  books.addActor({ handle: 'owner', kind: 'human', displayName: 'Owner' }, 'system');
  return 'owner';
}

function proposeCited(books: Books, draft: EntryDraft, note: string): number {
  const actor = firstHuman(books);
  const unique = `${note} [${books.status().head.hash.slice(0, 12)}-${String(books.proposals('all').length + 1)}]`;
  const source = addNoteSource(books, unique, actor);
  const prop = books.propose({ ...draft, cites: [{ source, quote: unique.split('\n')[0] ?? unique }] }, actor);
  return prop.id;
}

function ensureAccount(books: Books, number: string, name: string, cls: 'A' | 'L' | 'E' | 'R' | 'X'): void {
  if (books.accounts().some((a) => a.number === number)) return;
  books.addAccount({ number, name, class: cls }, firstHuman(books));
}

/** Propose a balanced opening-balance entry from ordinary dollar inputs. */
export function proposeOpeningBalances(
  books: Books,
  booksPath: string,
  input: { readonly asOf: string; readonly lines: readonly { account: string; name: string; dollars: string; class: 'A' | 'L' | 'E' | 'R' | 'X' }[] },
): { readonly proposalId: number; readonly register: CloseRegister } {
  if (!/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(input.asOf)) fail('INVALID_INPUT', 'opening date must be YYYY-MM-DD');
  const jeLines: { account: string; amountCents: bigint }[] = [];
  const stored: { account: string; name: string; cents: string }[] = [];
  for (const line of input.lines) {
    const cents = parseDollarOrZero(line.dollars, line.account);
    if (cents === 0n) continue;
    ensureAccount(books, line.account, line.name, line.class);
    const signed = line.class === 'A' || line.class === 'X' ? cents : -cents;
    jeLines.push({ account: line.account, amountCents: signed });
    stored.push({ account: line.account, name: line.name, cents: cents.toString() });
  }
  if (jeLines.length < 2) fail('UNBALANCED', 'opening balances need at least two non-zero accounts');
  const sum = jeLines.reduce((acc, l) => acc + l.amountCents, 0n);
  if (sum !== 0n) fail('UNBALANCED', `opening balances are off by ${formatMoney(sum, { grouping: true })}`);
  const proposalId = proposeCited(books, {
    date: input.asOf,
    memo: `Opening balances as of ${input.asOf}`,
    kind: 'opening',
    lines: jeLines,
    cites: [],
  }, `Opening balances as of ${input.asOf}`);
  const register = loadCloseRegister(booksPath);
  register.openingAsOf = input.asOf;
  register.openingLines = stored;
  saveCloseRegister(booksPath, register);
  return { proposalId, register };
}

function payoutLines(row: PayoutRow, accounts: { clearing: string; revenue: string; fee: string; refund: string; tax: string }): EntryDraft['lines'] {
  const taxCredit = row.taxInNetDeposit ? row.taxCollectedCents : 0n;
  const lines = [
    { account: accounts.clearing, amountCents: row.netCents, memo: row.memo },
    { account: accounts.fee, amountCents: row.feeCents, memo: 'Processor fees' },
    { account: accounts.refund, amountCents: row.refundCents, memo: 'Refunds' },
    { account: accounts.revenue, amountCents: -(row.grossCents), memo: 'Gross receipts' },
  ];
  if (taxCredit > 0n) lines.push({ account: accounts.tax, amountCents: -taxCredit, memo: 'Tax collected' });
  if (row.chargebackCents > 0n) lines.push({ account: accounts.fee, amountCents: row.chargebackCents, memo: 'Chargebacks' });
  return lines.filter((l) => l.amountCents !== 0n);
}

/** Propose gross-up entries from a payout CSV already stored as a source. */
export function proposePayoutCsv(
  books: Books,
  bytes: Buffer,
  accounts?: { clearing?: string; revenue?: string; fee?: string; refund?: string; tax?: string },
): readonly number[] {
  const stmt = parsePayoutCsv(bytes);
  const map = {
    clearing: accounts?.clearing ?? '1050',
    revenue: accounts?.revenue ?? '4000',
    fee: accounts?.fee ?? '6150',
    refund: accounts?.refund ?? '4090',
    tax: accounts?.tax ?? '2200',
  };
  ensureAccount(books, map.clearing, 'Transfers Clearing', 'A');
  ensureAccount(books, map.revenue, 'Gross Receipts', 'R');
  ensureAccount(books, map.fee, 'Processor Fees', 'X');
  ensureAccount(books, map.refund, 'Returns and Allowances', 'R');
  ensureAccount(books, map.tax, 'Sales Tax Payable', 'L');
  return stmt.rows.map((row) => proposeCited(books, {
    date: row.date,
    memo: row.memo,
    lines: payoutLines(row, map),
    cites: [],
  }, `${row.memo} ${row.date}`));
}

/** Import a vendor roster into the close register. */
export function importVendorRoster(booksPath: string, bytes: Buffer): CloseRegister {
  const rows = parseVendorRosterCsv(bytes);
  const register = loadCloseRegister(booksPath);
  const byId = new Map(register.vendors.map((v) => [v.vendorId, v]));
  for (const row of rows) {
    const prev = byId.get(row.vendorId);
    byId.set(row.vendorId, {
      vendorId: row.vendorId,
      legalName: row.legalName,
      classification: row.classification,
      w9OnFile: row.w9OnFile,
      ytdPaidCents: prev?.ytdPaidCents ?? '0',
      form: prev?.form ?? '1099-NEC',
    });
  }
  register.vendors = [...byId.values()];
  saveCloseRegister(booksPath, register);
  return register;
}

/** 1099 summary rows for the close screen and tax handoff. */
export function vendor1099Summary(register: CloseRegister, taxYear: number): readonly {
  vendorId: string; vendorName: string; totalPaidCents: bigint; reportable1099: boolean; w9OnFile: boolean; form: string;
}[] {
  return register.vendors.map((v) => {
    const paid = BigInt(v.ytdPaidCents);
    const reportable = v.form !== 'none' && meets1099Threshold(paid, taxYear, v.form === '1099-MISC' ? 'misc' : 'nec');
    return { vendorId: v.vendorId, vendorName: v.legalName, totalPaidCents: paid, reportable1099: reportable, w9OnFile: v.w9OnFile, form: v.form };
  });
}

const METHODS = new Set<string>(['straight-line', 'macrs-5yr', 'macrs-7yr', 'macrs-15yr', 'macrs-5yr-mq', 'macrs-7yr-mq', 'macrs-15yr-mq', 'macrs-27.5yr', 'macrs-39yr']);

/** Add or replace a fixed asset on the register from dollar inputs. */
export function saveFixedAsset(booksPath: string, input: {
  assetId: string; name: string; cost: string; salvage: string; placedInService: string; method: string; usefulLifeYears: number; propertyClass: string;
}): CloseRegister {
  if (!METHODS.has(input.method)) fail('INVALID_INPUT', `unknown depreciation method ${input.method}`);
  const register = loadCloseRegister(booksPath);
  const asset: CloseFixedAsset = {
    assetId: input.assetId.trim(),
    name: input.name.trim(),
    costCents: parseDollarInput(input.cost, 'cost').toString(),
    salvageCents: parseDollarOrZero(input.salvage, 'salvage').toString(),
    placedInService: input.placedInService,
    method: input.method,
    usefulLifeYears: input.usefulLifeYears,
    propertyClass: input.propertyClass,
    accumDeprCents: '0',
    disposedOn: null,
    proceedsCents: '0',
  };
  register.assets = [...register.assets.filter((a) => a.assetId !== asset.assetId), asset];
  saveCloseRegister(booksPath, register);
  return register;
}

function assetYearAndMonth(iso: string): { year: number; month: number } {
  if (!/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(iso)) fail('INVALID_INPUT', 'placed-in-service date must be YYYY-MM-DD');
  return { year: Number(iso.slice(0, 4)), month: Number(iso.slice(5, 7)) };
}

/** Propose the current-year depreciation entry for one registered asset. */
export function proposeAssetDepreciation(books: Books, booksPath: string, assetId: string, taxYear: number): number {
  const register = loadCloseRegister(booksPath);
  const asset = register.assets.find((a) => a.assetId === assetId);
  if (asset === undefined) fail('NOT_FOUND', `no fixed asset ${assetId}`);
  const pis = assetYearAndMonth(asset.placedInService);
  const schedule = computeDepreciationSchedule({
    assetId: asset.assetId,
    name: asset.name,
    placedInServiceYear: pis.year,
    placedInServiceMonth: pis.month,
    costCents: BigInt(asset.costCents),
    salvageCents: BigInt(asset.salvageCents),
    usefulLifeYears: asset.usefulLifeYears,
    method: asset.method as DepreciationMethod,
  });
  const row = schedule.find((r) => r.taxYear === taxYear);
  if (row === undefined) fail('INVALID_INPUT', `no depreciation for ${assetId} in ${String(taxYear)}`);
  ensureAccount(books, '6800', 'Depreciation Expense', 'X');
  ensureAccount(books, '1690', 'Accumulated Depreciation', 'A');
  const proposalId = proposeCited(books, {
    date: `${String(taxYear)}-12-31`,
    memo: `Depreciation ${asset.assetId} ${asset.name}`,
    lines: [
      { account: '6800', amountCents: row.depreciationCents },
      { account: '1690', amountCents: -row.depreciationCents },
    ],
    cites: [],
  }, `Depreciation ${asset.assetId}`);
  register.assets = register.assets.map((a) => a.assetId === assetId ? { ...a, accumDeprCents: row.accumDeprCents.toString() } : a);
  saveCloseRegister(booksPath, register);
  return proposalId;
}

/** Propose a disposal entry and mark the asset disposed on the register. */
export function proposeAssetDisposal(books: Books, booksPath: string, input: { assetId: string; date: string; proceeds: string }): number {
  const register = loadCloseRegister(booksPath);
  const asset = register.assets.find((a) => a.assetId === input.assetId);
  if (asset === undefined) fail('NOT_FOUND', `no fixed asset ${input.assetId}`);
  const result = computeAssetDisposal({
    assetId: asset.assetId,
    assetName: asset.name,
    disposalDate: input.date,
    costCents: BigInt(asset.costCents),
    accumDeprCents: BigInt(asset.accumDeprCents),
    proceedsCents: parseDollarOrZero(input.proceeds, 'proceeds'),
    isSection1245Property: !asset.method.startsWith('macrs-27') && asset.method !== 'macrs-39yr',
    accounts: { cashAccount: '1000', accumDeprAccount: '1690', assetAccount: '1600', gainLossAccount: '7900' },
  });
  ensureAccount(books, '1600', 'Fixed Assets', 'A');
  ensureAccount(books, '1690', 'Accumulated Depreciation', 'A');
  ensureAccount(books, '1000', 'Business Checking', 'A');
  ensureAccount(books, '7900', 'Gain or Loss on Disposal', 'R');
  const proposalId = proposeCited(books, {
    date: result.disposalJe.entryDate,
    memo: result.disposalJe.memo,
    lines: result.disposalJe.lines.map((l) => ({ account: l.account, amountCents: l.amountCents })),
    cites: [],
  }, result.disposalJe.memo);
  register.assets = register.assets.map((a) => a.assetId === asset.assetId
    ? { ...a, disposedOn: input.date, proceedsCents: parseDollarOrZero(input.proceeds, 'proceeds').toString() }
    : a);
  saveCloseRegister(booksPath, register);
  return proposalId;
}

/** Save a loan and propose the first payment split using the amortization engine. */
export function saveLoanAndProposePayment(books: Books, booksPath: string, input: {
  loanId: string; name: string; principal: string; rateBps: number; termMonths: number; startDate: string; payment: string;
  liabilityAccount: string; interestAccount: string; cashAccount: string;
}): { proposalId: number; register: CloseRegister } {
  const principal = parseDollarInput(input.principal, 'principal');
  const payment = parseDollarOrZero(input.payment, 'payment');
  const result = computeLoanAmortization({
    loanName: input.name,
    principalCents: principal,
    annualRateBps: input.rateBps,
    termMonths: input.termMonths,
    startDate: input.startDate,
    ...(payment > 0n ? { paymentOverrideCents: payment } : {}),
    accounts: {
      loanLiabilityAccount: input.liabilityAccount,
      interestExpenseAccount: input.interestAccount,
      cashAccount: input.cashAccount,
    },
  });
  ensureAccount(books, input.liabilityAccount, input.name, 'L');
  ensureAccount(books, input.interestAccount, 'Interest Expense', 'X');
  ensureAccount(books, input.cashAccount, 'Cash', 'A');
  const proposalId = proposeCited(books, {
    date: result.firstPaymentJe.entryDate,
    memo: result.firstPaymentJe.memo,
    lines: result.firstPaymentJe.lines.map((l) => ({ account: l.account, amountCents: l.amountCents })),
    cites: [],
  }, result.firstPaymentJe.memo);
  const register = loadCloseRegister(booksPath);
  const loan: CloseLoan = {
    loanId: input.loanId,
    name: input.name,
    beginningPrincipalCents: principal.toString(),
    annualRateBps: input.rateBps,
    paymentCents: result.regularPaymentCents.toString(),
    liabilityAccount: input.liabilityAccount,
    interestAccount: input.interestAccount,
    cashAccount: input.cashAccount,
  };
  register.loans = [...register.loans.filter((l) => l.loanId !== loan.loanId), loan];
  saveCloseRegister(booksPath, register);
  return { proposalId, register };
}

/** Record a vendor YTD payment in ordinary dollars. */
export function saveVendorPayment(booksPath: string, vendorId: string, dollars: string, form: CloseVendor['form']): CloseRegister {
  const register = loadCloseRegister(booksPath);
  const vendor = register.vendors.find((v) => v.vendorId === vendorId);
  if (vendor === undefined) fail('NOT_FOUND', `no vendor ${vendorId}`);
  register.vendors = register.vendors.map((v) => v.vendorId === vendorId
    ? { ...v, ytdPaidCents: parseDollarOrZero(dollars, 'ytd paid').toString(), form }
    : v);
  saveCloseRegister(booksPath, register);
  return register;
}

/** Tag a proposal with a property or class name. */
export function tagProposalClass(booksPath: string, proposalId: number, className: string): CloseRegister {
  const register = loadCloseRegister(booksPath);
  register.classTags = [...register.classTags.filter((t) => t.proposalId !== proposalId), { proposalId, className: className.trim() }];
  saveCloseRegister(booksPath, register);
  return register;
}
