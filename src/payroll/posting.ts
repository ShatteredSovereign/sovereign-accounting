/**
 * Automatic balanced double-entry ledger posting for finalized pay runs.
 * Enforces exact cent conservation (FM-023) and idempotent posting (FM-024).
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Books } from '../core/books.ts';
import { fail } from '../core/errors.ts';
import type { AccountClass } from '../core/events.ts';
import { buildBalancedJe } from '../schedules/validate.ts';
import type { ScheduleJeLine, ScheduleJeProposal } from '../schedules/types.ts';
import type { PayrollStore } from './store.ts';
import type { PayLineCalculation, PayrollAccountMap, PayRunRecord } from './types.ts';

/** Default chart-of-accounts mapping for payroll double-entry posting. */
export const DEFAULT_PAYROLL_ACCOUNTS: PayrollAccountMap = {
  wagesExpense: '6100',
  contractorExpense: '6110',
  employerTaxExpense: '6120',
  federalWithholdingLiab: '2100',
  stateWithholdingLiab: '2110',
  ficaLiab: '2120',
  futaSutaLiab: '2130',
  deductionsLiab: '2140',
  payrollCash: '1010',
};

const ACCOUNT_META: readonly { readonly key: keyof PayrollAccountMap; readonly name: string; readonly cls: AccountClass }[] = [
  { key: 'wagesExpense', name: 'Wages & Salaries Expense', cls: 'X' },
  { key: 'contractorExpense', name: 'Contractor Expense (1099)', cls: 'X' },
  { key: 'employerTaxExpense', name: 'Employer Payroll Tax Expense', cls: 'X' },
  { key: 'federalWithholdingLiab', name: 'Federal Withholding Payable', cls: 'L' },
  { key: 'stateWithholdingLiab', name: 'State Withholding Payable', cls: 'L' },
  { key: 'ficaLiab', name: 'FICA Taxes Payable', cls: 'L' },
  { key: 'futaSutaLiab', name: 'FUTA & SUTA Payable', cls: 'L' },
  { key: 'deductionsLiab', name: 'Payroll Deductions Payable', cls: 'L' },
  { key: 'payrollCash', name: 'Payroll Cash / Clearing', cls: 'A' },
];

/** Result of posting a pay run into Books. */
export interface PostPayRunResult {
  readonly run: PayRunRecord;
  readonly alreadyPosted: boolean;
  readonly entryNumber: number;
  readonly proposalId: number;
  readonly je: ScheduleJeProposal;
}

/** Builds a strictly balanced double-entry journal proposal for a pay run. */
export function buildPayrollJe(
  run: PayRunRecord,
  lines: readonly PayLineCalculation[],
  accountMap: PayrollAccountMap = DEFAULT_PAYROLL_ACCOUNTS,
): ScheduleJeProposal {
  let w2Gross = 0n;
  let c1099Gross = 0n;
  let erTax = 0n;
  let fedWh = 0n;
  let stateWh = 0n;
  let fica = 0n;
  let futaSuta = 0n;
  let deductions = 0n;
  let netPay = 0n;

  for (const l of lines) {
    if (l.workerKind === '1099') c1099Gross += l.grossPayCents;
    else w2Gross += l.grossPayCents;
    erTax += l.totalEmployerTaxesCents;
    fedWh += l.federalWithholdingCents;
    stateWh += l.stateWithholdingCents;
    fica += l.ssEmployeeCents + l.ssEmployerCents + l.medicareEmployeeCents + l.addlMedicareEmployeeCents + l.medicareEmployerCents;
    futaSuta += l.futaEmployerCents + l.sutaEmployerCents;
    deductions += l.preTaxDeductionCents + l.postTaxDeductionCents;
    netPay += l.netPayCents;
  }

  const jeLines: ScheduleJeLine[] = [
    { account: accountMap.wagesExpense, amountCents: w2Gross, memo: 'W-2 gross wages' },
    { account: accountMap.contractorExpense, amountCents: c1099Gross, memo: '1099 contractor compensation' },
    { account: accountMap.employerTaxExpense, amountCents: erTax, memo: 'Employer payroll taxes (FICA/FUTA/SUTA)' },
    { account: accountMap.federalWithholdingLiab, amountCents: -fedWh, memo: 'Federal income tax withheld' },
    { account: accountMap.stateWithholdingLiab, amountCents: -stateWh, memo: 'State income tax withheld' },
    { account: accountMap.ficaLiab, amountCents: -fica, memo: 'Employee & employer FICA payable' },
    { account: accountMap.futaSutaLiab, amountCents: -futaSuta, memo: 'FUTA & SUTA payable' },
    { account: accountMap.deductionsLiab, amountCents: -deductions, memo: 'Pre-tax & post-tax deductions payable' },
    { account: accountMap.payrollCash, amountCents: -netPay, memo: 'Net payroll cash disbursement' },
  ];

  return buildBalancedJe(
    `Payroll run ${run.runId} (${run.periodStart} to ${run.periodEnd}) [idem:${run.idempotencyKey}]`,
    run.payDate,
    jeLines,
  );
}

function ensurePayrollAccounts(books: Books, accountMap: PayrollAccountMap, actor: string): void {
  const existing = new Set(books.accounts().map((a) => a.number));
  for (const meta of ACCOUNT_META) {
    const num = accountMap[meta.key];
    if (!existing.has(num)) {
      books.addAccount({ number: num, name: meta.name, class: meta.cls }, actor);
      existing.add(num);
    }
  }
}

function attachPayrollSourceDoc(books: Books, run: PayRunRecord, je: ScheduleJeProposal, actor: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'sa-payroll-src-'));
  try {
    const filePath = join(dir, `payroll-${run.runId}.json`);
    const payload = JSON.stringify(
      { runId: run.runId, idempotencyKey: run.idempotencyKey, payDate: run.payDate, memo: je.memo, lineCount: je.lines.length },
      null,
      2,
    );
    writeFileSync(filePath, payload, 'utf8');
    return books.addSource({ path: filePath, provenance: 'firm' }, actor).displayNo;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** Actor and optional custom account mapping for posting a pay run. */
export type PostPayRunActor = string | { readonly actor: string; readonly accountMap?: PayrollAccountMap };

/** Posts a finalized pay run into Books idempotently, linking the ledger entry number back to the store. */
export function postPayRunToBooks(
  store: PayrollStore,
  books: Books,
  runId: string,
  actorOrOpts: PostPayRunActor,
): PostPayRunResult {
  const actor = typeof actorOrOpts === 'string' ? actorOrOpts : actorOrOpts.actor;
  const accountMap = typeof actorOrOpts === 'string' ? DEFAULT_PAYROLL_ACCOUNTS : (actorOrOpts.accountMap ?? DEFAULT_PAYROLL_ACCOUNTS);
  const run = store.getPayRun(runId);
  if (run === null) fail('NOT_FOUND', `Pay run not found: ${runId}`);
  const lines = store.getPayRunLines(runId);
  const je = buildPayrollJe(run, lines, accountMap);

  if (run.ledgerEntryNumber !== null && run.ledgerProposalId !== null) {
    return {
      run,
      alreadyPosted: true,
      entryNumber: run.ledgerEntryNumber,
      proposalId: run.ledgerProposalId,
      je,
    };
  }

  ensurePayrollAccounts(books, accountMap, actor);
  const sourceNo = attachPayrollSourceDoc(books, run, je, actor);
  const proposal = books.propose(
    {
      date: je.entryDate,
      memo: je.memo,
      lines: je.lines.map((l) => (l.memo !== undefined ? { account: l.account, amountCents: l.amountCents, memo: l.memo } : { account: l.account, amountCents: l.amountCents })),
      cites: [{ source: sourceNo, quote: `Payroll run ${run.runId}` }],
    },
    actor,
  );
  const subj = books.subject(`proposal:${String(proposal.id)}`);
  books.sign(
    { subject: subj.ref, role: 'approver', statement: `Approved payroll run ${run.runId}`, contentHash: subj.contentHash },
    actor,
  );
  const posted = books.post(proposal.id, actor);
  const updated = store.markRunPosted(runId, posted.number, proposal.id);
  return {
    run: updated,
    alreadyPosted: false,
    entryNumber: posted.number,
    proposalId: proposal.id,
    je,
  };
}
