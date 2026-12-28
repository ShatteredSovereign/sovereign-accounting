/**
 * Plain-English PBC (Prepared-By-Client) questions for unresolved forensic findings.
 */
import { formatMoney } from '../core/money.ts';
import type { ForensicFinding, ForensicFindingKind, ForensicPbcQuestion } from './forensic-types.ts';

type QuestionFn = (finding: ForensicFinding, amount: string) => string;

const QUESTIONS: Readonly<Record<ForensicFindingKind, QuestionFn>> = {
  re_break: (f, amount) =>
    `Please explain the ${amount} difference between prior-year ending equity plus prior net income and the ${f.accountName} beginning balance.`,
  negative_cash: (f, amount) =>
    `The cash account ${f.account} ${f.accountName} shows ${amount}. Please confirm the bank statement balance and any outstanding items.`,
  negative_ar: (f, amount) =>
    `Accounts receivable ${f.account} is ${amount}. Please send the open-invoice listing that supports this credit balance.`,
  negative_ap: (f, amount) =>
    `Accounts payable ${f.account} is a debit of ${amount}. Please confirm vendor credits or misposted payments.`,
  abnormal_sign: (f, amount) =>
    `Account ${f.account} ${f.accountName} has an abnormal balance of ${amount}. Please explain the supporting documents.`,
  expensed_capex: (f, amount) =>
    `Was the ${amount} charge on ${f.accountName} a capital asset that should be depreciated rather than expensed?`,
  misposted_loan: (f, amount) =>
    `Was the ${amount} payment on ${f.accountName} a loan payment that should reduce the loan payable, with only interest in expense?`,
  misposted_disposal: (f, amount) =>
    `Were the ${amount} proceeds on ${f.accountName} from selling a fixed asset, and should the asset and accumulated depreciation be removed?`,
  suspense_balance: (f, amount) =>
    `Please categorize the ${amount} remaining in ${f.account} ${f.accountName} and send the source documents.`,
  yoy_variance: (f, amount) =>
    `Please explain why ${f.account} ${f.accountName} changed by ${amount} versus the prior period.`,
  txn_outlier: (f, amount) =>
    `Please provide support for the unusual ${amount} posting to ${f.account} ${f.accountName}.`,
};

/** Build one client-ready PBC question for each unresolved finding. */
export function buildPbcQuestions(findings: readonly ForensicFinding[]): ForensicPbcQuestion[] {
  return findings.map((finding) => ({
    findingId: finding.id,
    question: QUESTIONS[finding.kind](finding, formatMoney(finding.varianceCents)),
  }));
}
