/**
 * Built-in entity-specific year-end close, tax credits, and elections checklist catalog.
 */

/** Supported entity types for built-in engagement and tax-planning checklists. */
export type ChecklistEntityType =
  | 'personal-1040'
  | 'sole-prop-schedule-c'
  | 'partnership-1065'
  | 's-corp-1120s'
  | 'c-corp-1120';

/** Logical section of a checklist item. */
export type ChecklistCategory = 'year-end-close' | 'credits' | 'elections' | 'compliance';

/** Deterministic ledger trigger rule evaluated against the trial balance. */
export type ChecklistTriggerRule =
  | 'always'
  | 'has-revenue'
  | 'has-fixed-assets'
  | 'has-payroll'
  | 'has-distributions'
  | 'has-rd-software'
  | 'has-net-loss';

/** One static checklist template item in the built-in catalog. */
export interface ChecklistTemplateItem {
  readonly id: string;
  readonly category: ChecklistCategory;
  readonly title: string;
  readonly citation: string;
  readonly prompt: string;
  readonly triggerRule: ChecklistTriggerRule;
  readonly entities: readonly ChecklistEntityType[];
}

const ALL_ENTITIES: readonly ChecklistEntityType[] = [
  'personal-1040',
  'sole-prop-schedule-c',
  'partnership-1065',
  's-corp-1120s',
  'c-corp-1120',
];

const BUSINESS_ENTITIES: readonly ChecklistEntityType[] = [
  'sole-prop-schedule-c',
  'partnership-1065',
  's-corp-1120s',
  'c-corp-1120',
];

const PASS_THROUGH_ENTITIES: readonly ChecklistEntityType[] = [
  'sole-prop-schedule-c',
  'partnership-1065',
  's-corp-1120s',
];

/** Ordered list of all supported checklist entity types. */
export const CHECKLIST_ENTITY_TYPES: readonly ChecklistEntityType[] = ALL_ENTITIES;

/** Built-in year-end close, credits, and elections catalog across all 5 entity types. */
export const CHECKLIST_CATALOG: readonly ChecklistTemplateItem[] = [
  {
    id: 'CLOSE-01',
    category: 'year-end-close',
    title: 'Bank & Credit Card Reconciliations',
    citation: 'Close Tie-Out',
    prompt: 'All bank, cash, and credit-card accounts reconciled to year-end statements with zero unexplained variance.',
    triggerRule: 'always',
    entities: ALL_ENTITIES,
  },
  {
    id: 'CLOSE-02',
    category: 'year-end-close',
    title: '1099-NEC / 1099-MISC Vendor Review',
    citation: 'IRC §6041',
    prompt: 'W-9s on file and reportable non-corporate service vendors >= $600 identified for 1099 filing.',
    triggerRule: 'always',
    entities: BUSINESS_ENTITIES,
  },
  {
    id: 'ELEC-QBI',
    category: 'elections',
    title: 'QBI Deduction (§199A) & Aggregation Review',
    citation: 'IRC §199A',
    prompt: 'Evaluate Qualified Business Income eligibility, SSTB limits, W-2 wage/UBIA limits, and aggregation election.',
    triggerRule: 'has-revenue',
    entities: PASS_THROUGH_ENTITIES,
  },
  {
    id: 'ELEC-179',
    category: 'elections',
    title: '§179 Expensing vs. Bonus Depreciation',
    citation: 'IRC §179 / §168(k)',
    prompt: 'Compare §179 immediate expensing against bonus depreciation and state conformity on current-year additions.',
    triggerRule: 'has-fixed-assets',
    entities: BUSINESS_ENTITIES,
  },
  {
    id: 'ELEC-DMSH',
    category: 'elections',
    title: 'De Minimis Safe Harbor Election',
    citation: 'Treas. Reg. §1.263(a)-1(f)',
    prompt: 'Confirm capitalization policy and attach annual de minimis safe harbor statement ($2,500 / $5,000 per invoice).',
    triggerRule: 'has-fixed-assets',
    entities: BUSINESS_ENTITIES,
  },
  {
    id: 'ELEC-PTET',
    category: 'elections',
    title: 'Pass-Through Entity Tax (PTET) Election',
    citation: 'IRS Notice 2020-75',
    prompt: 'Evaluate state PTET election eligibility, payment deadline, and federal SALT cap workaround benefit.',
    triggerRule: 'has-revenue',
    entities: ['partnership-1065', 's-corp-1120s'],
  },
  {
    id: 'COMP-SCORP',
    category: 'compliance',
    title: 'S-Corp Officer Reasonable Compensation',
    citation: 'IRC §1366 / Rev. Rul. 74-44',
    prompt: 'Verify officer W-2 compensation is documented and reasonable relative to shareholder distributions.',
    triggerRule: 'has-distributions',
    entities: ['s-corp-1120s'],
  },
  {
    id: 'PLAN-RET',
    category: 'elections',
    title: 'Retirement (SEP / Solo 401k / IRA) & HSA Deadlines',
    citation: 'IRC §404 / §223',
    prompt: 'Confirm plan adoption, employer/employee contribution ceilings, and funding deadlines before filing.',
    triggerRule: 'always',
    entities: ['personal-1040', 'sole-prop-schedule-c', 'partnership-1065', 's-corp-1120s'],
  },
  {
    id: 'CRED-RD',
    category: 'credits',
    title: 'R&D Tax Credit (§41) & §174 Amortization',
    citation: 'IRC §41 / §174',
    prompt: 'Evaluate qualified research expenses for §41 credit and confirm §174 domestic/foreign amortization treatment.',
    triggerRule: 'has-rd-software',
    entities: BUSINESS_ENTITIES,
  },
  {
    id: 'ELEC-HOME',
    category: 'elections',
    title: 'Home Office Deduction / Accountable Plan',
    citation: 'IRC §280A',
    prompt: 'Evaluate simplified vs. actual home-office deduction (Schedule C) or accountable-plan reimbursement (S-Corp).',
    triggerRule: 'always',
    entities: ['sole-prop-schedule-c', 's-corp-1120s'],
  },
  {
    id: 'COMP-FBAR',
    category: 'compliance',
    title: 'Foreign Accounts (FBAR FinCEN 114 / Form 8938)',
    citation: '31 USC §5314 / IRC §6038D',
    prompt: 'Confirm whether aggregate foreign financial accounts exceeded $10,000 at any point during the year.',
    triggerRule: 'always',
    entities: ALL_ENTITIES,
  },
  {
    id: 'COMP-EST',
    category: 'compliance',
    title: 'Estimated Tax Safe Harbor & Carryforwards',
    citation: 'IRC §6654 / §6655 / §172 / §1212',
    prompt: 'Verify 100%/110% prior-year safe harbor payments and tie out capital-loss, passive, and NOL carryforwards.',
    triggerRule: 'has-net-loss',
    entities: ALL_ENTITIES,
  },
];
