/**
 * Deterministic bank-import category rules matched against the active Chart of Accounts.
 * Opening owner capital never lands on revenue or 6999; unmatched rows fall back to 6999.
 */
import type { Account, Books } from '../core/books.ts';
import { fail } from '../core/errors.ts';
import type { AccountClass } from '../core/events.ts';
import { FULL_SPLIT_BPS, type CategorizationRule } from './categorization.ts';

/** Holding account used only when no category rule matches. */
export const BANK_IMPORT_FALLBACK_ACCOUNT = '6999';
export const BANK_IMPORT_FALLBACK_NAME = 'Uncategorized Activity';

interface CategorySpec {
  readonly key: string;
  readonly preferred: readonly string[];
  readonly nameNeedles: readonly string[];
  readonly createNumber: string;
  readonly createName: string;
  readonly cls: AccountClass;
}

const PRIORITY_EQUITY_OPENING = 10;
const PRIORITY_EQUITY_OWNER = 11;
const PRIORITY_EQUITY_CAPITAL = 12;
const PRIORITY_EQUITY_OWNER_CAPITAL = 13;
const PRIORITY_EQUITY_OPENING_DEPOSIT = 14;
const PRIORITY_EQUITY_CONTRIBUTION = 15;
const PRIORITY_LIABILITY_LOAN = 16;
const PRIORITY_EQUITY_TRANSFER = 17;
const PRIORITY_REV_CLIENT = 20;
const PRIORITY_REV_INVOICE = 21;
const PRIORITY_REV_STRIPE = 22;
const PRIORITY_REV_CONSULTING = 23;
const PRIORITY_REV_INFLOW = 24;

const REVENUE_INFLOW_REGEX: readonly string[] = [
  String.raw`\binv\b`,
  String.raw`\binvoice\b`,
  String.raw`\bach\s+deposit\b`,
  String.raw`\bwire\s+deposit\b`,
  String.raw`\bdirect\s+deposit\b`,
  String.raw`\bclient\b`,
  String.raw`\bcustomer\b`,
  String.raw`\bretainer\b`,
  String.raw`\bconsulting\b`,
  String.raw`\bstripe\b`,
  String.raw`\bsquare\b`,
];
const PRIORITY_RENT = 30;
const PRIORITY_LEASE = 31;
const PRIORITY_UTIL_UTILITIES = 40;
const PRIORITY_UTIL_ELECTRIC = 41;
const PRIORITY_UTIL_WATER = 42;
const PRIORITY_UTIL_INTERNET = 43;
const PRIORITY_OFFICE_STAPLES = 50;
const PRIORITY_OFFICE_DEPOT = 51;
const PRIORITY_OFFICE_SUPPLIES = 52;
const PRIORITY_SOFT_SOFTWARE = 60;
const PRIORITY_SOFT_SAAS = 61;
const PRIORITY_SOFT_SUBSCRIPTION = 62;
const PRIORITY_SOFT_HOSTING = 63;
const PRIORITY_DRAW = 18;
const PRIORITY_LOAN_PAYMENT = 19;
const PRIORITY_PAYROLL = 27;
const PRIORITY_FIXED_ASSET = 70;

/** IRS de minimis safe-harbor capitalization floor: $2,500.00. */
export const FIXED_ASSET_CAPITALIZATION_CENTS = 250_000n;

const DRAW_OUTFLOW_REGEX: readonly string[] = [
  String.raw`\bowner(?:'s)?\s+draw\b`,
  String.raw`\bmember\s+distribution\b`,
  String.raw`\bowner\s+transfer\b`,
  String.raw`\bpartner\s+distribution\b`,
  String.raw`\bshareholder\s+distribution\b`,
];
const LOAN_PAYMENT_REGEX: readonly string[] = [
  String.raw`\bloan\s+payment\b`,
  String.raw`\btruck\s+loan\b`,
  String.raw`\bauto\s+loan\b`,
  String.raw`\bsba\s+loan\b`,
  String.raw`\bnote\s+payable\b`,
];
const PAYROLL_OUTFLOW_REGEX: readonly string[] = [
  String.raw`\bgusto\b`,
  String.raw`\badp\b`,
  String.raw`\bpaychex\b`,
  String.raw`\bpayroll\b`,
  String.raw`\bwages\b`,
  String.raw`\bdirect\s+deposit\s+payroll\b`,
];
const FIXED_ASSET_REGEX: readonly string[] = [
  String.raw`\bdell\s+server\b`,
  String.raw`\bequipment(?:\s+purchase)?\b`,
  String.raw`\bmachinery\b`,
  String.raw`\bvehicle\s+purchase\b`,
];

const CATEGORY_SPECS: readonly CategorySpec[] = [
  { key: 'equity', preferred: ['3000'], nameNeedles: ['owner equity', 'owner capital', 'capital', 'net worth', 'partners capital', 'common stock'], createNumber: '3000', createName: "Owner's Equity", cls: 'E' },
  { key: 'revenue', preferred: ['4000', '4100'], nameNeedles: ['gross receipts', 'sales', 'revenue', 'consulting'], createNumber: '4000', createName: 'Gross Receipts', cls: 'R' },
  { key: 'loan', preferred: ['2500', '2700'], nameNeedles: ['loan payable', 'notes payable', 'note payable'], createNumber: '2500', createName: 'Loan Payable', cls: 'L' },
  { key: 'rent', preferred: ['6110'], nameNeedles: ['rent expense', 'lease expense'], createNumber: '6110', createName: 'Rent Expense', cls: 'X' },
  { key: 'utilities', preferred: ['6210'], nameNeedles: ['utilities'], createNumber: '6210', createName: 'Utilities Expense', cls: 'X' },
  { key: 'office', preferred: ['6310'], nameNeedles: ['office supplies'], createNumber: '6310', createName: 'Office Supplies', cls: 'X' },
  { key: 'software', preferred: ['6320'], nameNeedles: ['software & subscriptions', 'software and subscriptions'], createNumber: '6320', createName: 'Software & Subscriptions', cls: 'X' },
  { key: 'draws', preferred: ['3100', '3200'], nameNeedles: ['owner draw', 'owner draws', 'distribution', 'distributions'], createNumber: '3100', createName: "Owner's Draw", cls: 'E' },
  { key: 'payroll', preferred: ['6100'], nameNeedles: ['payroll', 'wages', 'salaries', 'compensation of officers'], createNumber: '6100', createName: 'Payroll / Wages', cls: 'X' },
  { key: 'assets', preferred: ['1500'], nameNeedles: ['equipment', 'machinery', 'fixed asset', 'vehicle'], createNumber: '1500', createName: 'Equipment', cls: 'A' },
];

function accountMatches(account: Account, spec: CategorySpec): boolean {
  if (spec.preferred.includes(account.number) && account.class === spec.cls) return true;
  const name = account.name.toLowerCase();
  return spec.nameNeedles.some((needle) => name.includes(needle)) && account.class === spec.cls;
}

function findCategoryAccount(accounts: readonly Account[], spec: CategorySpec): Account | undefined {
  const preferred = spec.preferred
    .map((num) => accounts.find((a) => a.number === num && a.class === spec.cls))
    .find((a) => a !== undefined);
  if (preferred !== undefined) return preferred;
  return accounts.find((a) => accountMatches(a, spec));
}

function specAt(index: number): CategorySpec {
  const spec = CATEGORY_SPECS[index];
  if (spec === undefined) fail('INVALID_INPUT', `missing category spec ${String(index)}`);
  return spec;
}

function findNamedCategoryAccount(accounts: readonly Account[], spec: CategorySpec): Account | undefined {
  const byName = accounts.find((account) => account.class === spec.cls && spec.nameNeedles.some((needle) => account.name.toLowerCase().includes(needle)));
  if (byName !== undefined) return byName;
  return spec.preferred
    .map((num) => accounts.find((account) => account.number === num && account.class === spec.cls && spec.nameNeedles.some((needle) => account.name.toLowerCase().includes(needle))))
    .find((account) => account !== undefined);
}

function nextFreeAccountNumber(books: Books, start: string): string {
  let candidate = Number.parseInt(start, 10);
  while (books.accounts().some((account) => account.number === String(candidate))) candidate += 1;
  return String(candidate);
}

function ensureNamedOrCreatedAccount(books: Books, spec: CategorySpec, actor: string): string {
  const found = findNamedCategoryAccount(books.accounts(), spec);
  if (found !== undefined) return found.number;
  const number = books.accounts().some((account) => account.number === spec.createNumber)
    ? nextFreeAccountNumber(books, spec.createNumber)
    : spec.createNumber;
  books.addAccount({ number, name: spec.createName, class: spec.cls }, actor);
  return number;
}

function ensureNamedAccount(books: Books, spec: CategorySpec, actor: string): string {
  const found = findCategoryAccount(books.accounts(), spec);
  if (found !== undefined) return found.number;
  if (books.accounts().some((a) => a.number === spec.createNumber)) {
    return spec.createNumber;
  }
  books.addAccount({ number: spec.createNumber, name: spec.createName, class: spec.cls }, actor);
  return spec.createNumber;
}

/** Ensures 6999 Uncategorized Activity exists and returns its number. */
export function ensureBankImportFallback(books: Books, actor: string): string {
  if (!books.accounts().some((a) => a.number === BANK_IMPORT_FALLBACK_ACCOUNT)) {
    books.addAccount({ number: BANK_IMPORT_FALLBACK_ACCOUNT, name: BANK_IMPORT_FALLBACK_NAME, class: 'X' }, actor);
  }
  return BANK_IMPORT_FALLBACK_ACCOUNT;
}

function rule(spec: {
  readonly id: string;
  readonly priority: number;
  readonly token: string;
  readonly direction: CategorizationRule['direction'];
  readonly account: string;
}): CategorizationRule {
  return { id: spec.id, priority: spec.priority, matchContains: [spec.token], direction: spec.direction, splits: [{ account: spec.account, basisPoints: FULL_SPLIT_BPS }] };
}

function revenueRegexRule(account: string): CategorizationRule {
  return {
    id: 'rev-inflow',
    priority: PRIORITY_REV_INFLOW,
    matchContains: [],
    matchRegex: REVENUE_INFLOW_REGEX,
    direction: 'inflow',
    splits: [{ account, basisPoints: FULL_SPLIT_BPS }],
  };
}

function outflowRegexRule(spec: {
  readonly id: string;
  readonly priority: number;
  readonly patterns: readonly string[];
  readonly account: string;
  readonly minAbsCents?: bigint;
}): CategorizationRule {
  return {
    id: spec.id,
    priority: spec.priority,
    matchContains: [],
    matchRegex: spec.patterns,
    direction: 'outflow',
    ...(spec.minAbsCents === undefined ? {} : { minAbsCents: spec.minAbsCents }),
    splits: [{ account: spec.account, basisPoints: FULL_SPLIT_BPS }],
  };
}

interface CategoryAccounts {
  readonly equity: string;
  readonly revenue: string;
  readonly loan: string;
  readonly rent: string;
  readonly utilities: string;
  readonly office: string;
  readonly software: string;
  readonly draws: string;
  readonly payroll: string;
  readonly assets: string;
}

const TOKEN_RULE_SPECS: readonly (readonly [string, number, string, CategorizationRule['direction'], keyof CategoryAccounts])[] = [
  ['equity-opening', PRIORITY_EQUITY_OPENING, 'opening', 'inflow', 'equity'],
  ['equity-owner', PRIORITY_EQUITY_OWNER, 'owner contribution', 'inflow', 'equity'],
  ['equity-capital', PRIORITY_EQUITY_CAPITAL, 'capital injection', 'inflow', 'equity'],
  ['equity-owner-capital', PRIORITY_EQUITY_OWNER_CAPITAL, 'owner capital', 'inflow', 'equity'],
  ['equity-opening-deposit', PRIORITY_EQUITY_OPENING_DEPOSIT, 'opening deposit', 'inflow', 'equity'],
  ['equity-contribution', PRIORITY_EQUITY_CONTRIBUTION, 'contribution', 'inflow', 'equity'],
  ['liability-loan', PRIORITY_LIABILITY_LOAN, 'loan', 'inflow', 'loan'],
  ['equity-transfer', PRIORITY_EQUITY_TRANSFER, 'transfer', 'inflow', 'equity'],
  ['rev-client', PRIORITY_REV_CLIENT, 'client payment', 'inflow', 'revenue'],
  ['rev-invoice', PRIORITY_REV_INVOICE, 'invoice payment', 'inflow', 'revenue'],
  ['rev-stripe', PRIORITY_REV_STRIPE, 'stripe', 'inflow', 'revenue'],
  ['rev-consulting', PRIORITY_REV_CONSULTING, 'consulting', 'inflow', 'revenue'],
  ['rent', PRIORITY_RENT, 'rent', 'outflow', 'rent'],
  ['lease', PRIORITY_LEASE, 'lease', 'outflow', 'rent'],
  ['util-utilities', PRIORITY_UTIL_UTILITIES, 'utilities', 'outflow', 'utilities'],
  ['util-electric', PRIORITY_UTIL_ELECTRIC, 'electric', 'outflow', 'utilities'],
  ['util-water', PRIORITY_UTIL_WATER, 'water', 'outflow', 'utilities'],
  ['util-internet', PRIORITY_UTIL_INTERNET, 'internet', 'outflow', 'utilities'],
  ['office-staples', PRIORITY_OFFICE_STAPLES, 'staples', 'outflow', 'office'],
  ['office-depot', PRIORITY_OFFICE_DEPOT, 'office depot', 'outflow', 'office'],
  ['office-supplies', PRIORITY_OFFICE_SUPPLIES, 'office supplies', 'outflow', 'office'],
  ['soft-software', PRIORITY_SOFT_SOFTWARE, 'software', 'outflow', 'software'],
  ['soft-saas', PRIORITY_SOFT_SAAS, 'saas', 'outflow', 'software'],
  ['soft-subscription', PRIORITY_SOFT_SUBSCRIPTION, 'subscription', 'outflow', 'software'],
  ['soft-hosting', PRIORITY_SOFT_HOSTING, 'hosting', 'outflow', 'software'],
];

function ensureCategoryAccounts(books: Books, actor: string): CategoryAccounts {
  return {
    equity: ensureNamedAccount(books, specAt(0), actor),
    revenue: ensureNamedAccount(books, specAt(1), actor),
    loan: ensureNamedAccount(books, specAt(2), actor),
    rent: ensureNamedAccount(books, specAt(3), actor),
    utilities: ensureNamedAccount(books, specAt(4), actor),
    office: ensureNamedAccount(books, specAt(5), actor),
    software: ensureNamedAccount(books, specAt(6), actor),
    draws: ensureNamedOrCreatedAccount(books, specAt(7), actor),
    payroll: ensureNamedOrCreatedAccount(books, specAt(8), actor),
    assets: ensureNamedOrCreatedAccount(books, specAt(9), actor),
  };
}

function extraCategoryRules(accounts: CategoryAccounts): readonly CategorizationRule[] {
  return [
    revenueRegexRule(accounts.revenue),
    outflowRegexRule({ id: 'equity-draw', priority: PRIORITY_DRAW, patterns: DRAW_OUTFLOW_REGEX, account: accounts.draws }),
    outflowRegexRule({ id: 'liability-loan-payment', priority: PRIORITY_LOAN_PAYMENT, patterns: LOAN_PAYMENT_REGEX, account: accounts.loan }),
    outflowRegexRule({ id: 'expense-payroll', priority: PRIORITY_PAYROLL, patterns: PAYROLL_OUTFLOW_REGEX, account: accounts.payroll }),
    outflowRegexRule({ id: 'asset-capitalize', priority: PRIORITY_FIXED_ASSET, patterns: FIXED_ASSET_REGEX, account: accounts.assets, minAbsCents: FIXED_ASSET_CAPITALIZATION_CENTS }),
  ];
}

/** Builds COA-aware categorization rules for one books file, creating missing category accounts. */
export function buildBankImportRules(books: Books, actor: string): readonly CategorizationRule[] {
  const accounts = ensureCategoryAccounts(books, actor);
  const tokenRules = TOKEN_RULE_SPECS.map(([id, priority, token, direction, key]) => rule({
    id, priority, token, direction, account: accounts[key],
  }));
  return [...tokenRules, ...extraCategoryRules(accounts)];
}
