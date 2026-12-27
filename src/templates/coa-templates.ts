/**
 * Three-tier Chart of Accounts templates on one double-entry core so users graduate from
 * personal finances -> solo/small business -> multi-client firm with zero conversion loss.
 */
import type { Books } from '../core/books.ts';
import { fail } from '../core/errors.ts';
import type { AccountClass, NormalSide } from '../core/events.ts';

/** Supported workspace tiers sharing the exact same immutable double-entry ledger core. */
export type WorkspaceTier = 'personal' | 'business' | 'firm';

/** Built-in Chart of Accounts template identifiers. */
export type CoaTemplateId = 'personal' | 'sole-prop-schedule-c' | 'llc-partnership' | 's-corp';

/** One template account definition with optional tax-handoff line tag (no tax return computation). */
export interface TemplateAccount {
  readonly number: string;
  readonly name: string;
  readonly class: AccountClass;
  readonly normal: NormalSide;
  readonly taxLine: string;
}

/** Complete Chart of Accounts template metadata and account list. */
export interface CoaTemplate {
  readonly id: CoaTemplateId;
  readonly tier: WorkspaceTier;
  readonly label: string;
  readonly accounts: readonly TemplateAccount[];
}

/** Result of applying a COA template to a books file (idempotent: existing numbers are skipped). */
export interface ApplyCoaResult {
  readonly templateId: CoaTemplateId;
  readonly added: readonly string[];
  readonly skipped: readonly string[];
}

type AcctTuple = readonly [string, string, AccountClass, NormalSide, string];

function expandRows(rows: readonly AcctTuple[]): readonly TemplateAccount[] {
  return rows.map(([number, name, cls, normal, taxLine]) => ({
    number,
    name,
    class: cls,
    normal,
    taxLine,
  }));
}

const PERSONAL_ROWS: readonly AcctTuple[] = [
  ['1000', 'Personal Checking', 'A', 'D', 'BalanceSheet:Cash'],
  ['1010', 'Personal Savings', 'A', 'D', 'BalanceSheet:Cash'],
  ['1200', 'Taxable Brokerage', 'A', 'D', 'ScheduleD:Basis'],
  ['1500', 'Primary Residence', 'A', 'D', 'BalanceSheet:RealEstate'],
  ['2000', 'Personal Credit Card', 'L', 'C', 'BalanceSheet:CreditCard'],
  ['2500', 'Home Mortgage', 'L', 'C', 'ScheduleA:Mortgage'],
  ['3000', 'Personal Net Worth', 'E', 'C', 'BalanceSheet:NetWorth'],
  ['4000', 'W-2 Wages and Salary', 'R', 'C', 'Form1040:Line1a'],
  ['4100', 'Taxable Interest Income', 'R', 'C', 'ScheduleB:Interest'],
  ['4200', 'Ordinary Dividends', 'R', 'C', 'ScheduleB:Dividends'],
  ['4300', 'Realized Capital Gains', 'R', 'C', 'ScheduleD:NetGain'],
  ['4400', 'Rental Income', 'R', 'C', 'ScheduleE:RentsReceived'],
  ['5100', 'Medical and Dental', 'X', 'D', 'ScheduleA:Medical'],
  ['5200', 'State and Local Taxes', 'X', 'D', 'ScheduleA:SALT'],
  ['5300', 'Charitable Contributions', 'X', 'D', 'ScheduleA:Charity'],
  ['5400', 'Rental Property Expenses', 'X', 'D', 'ScheduleE:Expenses'],
  ['5900', 'Personal Living Expenses', 'X', 'D', 'NonDeductible:Living'],
];

const BUSINESS_BASE_ROWS: readonly AcctTuple[] = [
  ['1000', 'Business Checking', 'A', 'D', 'BalanceSheet:Cash'],
  ['1100', 'Accounts Receivable', 'A', 'D', 'BalanceSheet:AR'],
  ['2000', 'Accounts Payable', 'L', 'C', 'BalanceSheet:AP'],
  ['2100', 'Business Credit Card', 'L', 'C', 'BalanceSheet:CreditCard'],
  ['5000', 'Cost of Goods Sold', 'X', 'D', 'ScheduleC:Line4'],
  ['6100', 'Advertising', 'X', 'D', 'ScheduleC:Line8'],
  ['6200', 'Contract Labor (1099-NEC)', 'X', 'D', 'ScheduleC:Line11:1099NEC'],
  ['6300', 'Office and Software', 'X', 'D', 'ScheduleC:Line18'],
  ['6400', 'Legal and Professional', 'X', 'D', 'ScheduleC:Line17'],
  ['6500', 'Travel and Meals', 'X', 'D', 'ScheduleC:Line24'],
  ['6900', 'Uncategorized Suspense', 'X', 'D', 'Review:Suspense'],
];

const SOLE_PROP_ACCOUNTS = expandRows([
  ...BUSINESS_BASE_ROWS,
  ['3000', 'Owner Equity', 'E', 'C', 'BalanceSheet:Equity'],
  ['3100', 'Owner Draws', 'E', 'D', 'BalanceSheet:Draws'],
  ['4000', 'Gross Receipts', 'R', 'C', 'ScheduleC:Line1'],
]);

const LLC_PARTNERSHIP_ACCOUNTS = expandRows([
  ...BUSINESS_BASE_ROWS,
  ['3000', 'Partners Capital', 'E', 'C', 'Form1065:ScheduleL:Capital'],
  ['3100', 'Partner Distributions', 'E', 'D', 'Form1065:ScheduleM2:Distributions'],
  ['4000', 'Partnership Gross Receipts', 'R', 'C', 'Form1065:Line1a'],
  ['6600', 'Guaranteed Payments to Partners', 'X', 'D', 'Form1065:Line10'],
]);

const SCORP_ACCOUNTS = expandRows([
  ...BUSINESS_BASE_ROWS,
  ['3000', 'Common Stock', 'E', 'C', 'Form1120S:ScheduleL:Stock'],
  ['3100', 'Retained Earnings (AAA)', 'E', 'C', 'Form1120S:ScheduleM2:AAA'],
  ['3200', 'Shareholder Distributions', 'E', 'D', 'Form1120S:ScheduleM2:Distributions'],
  ['4000', 'S-Corp Gross Receipts', 'R', 'C', 'Form1120S:Line1a'],
  ['6600', 'Compensation of Officers', 'X', 'D', 'Form1120S:Line7'],
  ['6700', 'Payroll Taxes', 'X', 'D', 'Form1120S:Line12'],
]);

const TEMPLATE_ENTITY_TYPE: ReadonlyMap<CoaTemplateId, string> = new Map([
  ['personal', 'individual'],
  ['sole-prop-schedule-c', 'sole_prop'],
  ['llc-partnership', 'partnership'],
  ['s-corp', 's_corp'],
]);

const TEMPLATES: ReadonlyMap<CoaTemplateId, CoaTemplate> = new Map([
  ['personal', { id: 'personal', tier: 'personal', label: 'Personal Finances & Tax-Prep Readiness', accounts: expandRows(PERSONAL_ROWS) }],
  ['sole-prop-schedule-c', { id: 'sole-prop-schedule-c', tier: 'business', label: 'Solo / Sole Proprietor (Schedule C)', accounts: SOLE_PROP_ACCOUNTS }],
  ['llc-partnership', { id: 'llc-partnership', tier: 'business', label: 'Multi-Member LLC / Partnership (Form 1065)', accounts: LLC_PARTNERSHIP_ACCOUNTS }],
  ['s-corp', { id: 's-corp', tier: 'firm', label: 'S-Corporation (Form 1120-S)', accounts: SCORP_ACCOUNTS }],
]);

/** List all built-in three-tier Chart of Accounts templates. */
export function listCoaTemplates(): readonly CoaTemplate[] {
  return [...TEMPLATES.values()];
}

/** Look up a Chart of Accounts template by id (ReadonlyMap, FM-026). */
export function getCoaTemplate(id: string): CoaTemplate {
  const tpl = TEMPLATES.get(id as CoaTemplateId);
  if (tpl === undefined) fail('NOT_FOUND', `unknown COA template "${id}"`);
  return tpl;
}

/**
 * Idempotently apply a Chart of Accounts template to a Books instance.
 * Existing account numbers are skipped so users can graduate tiers with zero conversion loss.
 */
export function applyCoaTemplate(books: Books, id: CoaTemplateId, by: string): ApplyCoaResult {
  const tpl = getCoaTemplate(id);
  const existing = new Set(books.accounts().map((a) => a.number));
  const added: string[] = [];
  const skipped: string[] = [];
  for (const acct of tpl.accounts) {
    if (existing.has(acct.number)) {
      skipped.push(acct.number);
    } else {
      books.addAccount({ number: acct.number, name: acct.name, class: acct.class, normal: acct.normal }, by);
      added.push(acct.number);
    }
  }
  const entityType = TEMPLATE_ENTITY_TYPE.get(tpl.id);
  if (entityType !== undefined) books.configure({ templateId: tpl.id, entityType }, by);
  return { templateId: tpl.id, added, skipped };
}
