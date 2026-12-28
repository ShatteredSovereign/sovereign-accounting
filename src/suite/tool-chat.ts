/**
 * Deterministic offline chat answers for cash, trial balance, balance sheet,
 * pending proposals, and posted net income. No network or LLM call.
 */
import { Books, buildBalanceSheet, buildIncomeStatement, formatMoney } from '../core/index.ts';

function money(cents: bigint): string {
  return `$${formatMoney(cents, { grouping: true })}`;
}

function pendingSuffix(open: number): string {
  if (open <= 0) return '';
  const noun = open === 1 ? 'proposal' : 'proposals';
  return ` (${String(open)} open ${noun} awaiting approval)`;
}

function cashAccountRows(books: Books): readonly { readonly account: string; readonly name: string; readonly cents: bigint }[] {
  const cash = books.accounts().filter((a) => a.class === 'A' && /cash|checking|bank|savings/i.test(`${a.number} ${a.name}`));
  const tb = books.trialBalance();
  return cash.map((a) => ({
    account: a.number,
    name: a.name,
    cents: tb.rows.find((r) => r.account === a.number)?.balanceCents ?? 0n,
  }));
}

/** Formats the live cash / bank balance, mentioning unapproved proposals when any exist. */
export function formatCashBalanceReply(books: Books): string {
  const rows = cashAccountRows(books);
  const total = rows.reduce((sum, r) => sum + r.cents, 0n);
  const detail = rows.map((r) => `${r.account} ${r.name} ${money(r.cents)}`).join('; ');
  const open = books.status().openProposals;
  const body = detail === '' ? `Cash balance: ${money(total)}` : `Cash balance: ${money(total)} [${detail}]`;
  return `${body}${pendingSuffix(open)}.`;
}

/** Formats posted net income and notes open proposals waiting in the queue. */
export function formatNetIncomeReply(books: Books): string {
  const is = buildIncomeStatement(books.trialBalance());
  const open = books.status().openProposals;
  return `Posted Net Income: ${money(is.netIncomeCents)}${pendingSuffix(open)}. Revenue ${money(is.totalRevenueCents)}, Expenses ${money(is.totalExpenseCents)}.`;
}

/** Formats a compact live trial balance. */
export function formatTrialBalanceReply(books: Books): string {
  const tb = books.trialBalance();
  const lines = tb.rows.map((r) => `${r.account} ${r.name} DR ${money(r.debitCents)} CR ${money(r.creditCents)}`);
  const badge = tb.balanced ? 'Balanced $0.00' : 'OUT OF BALANCE';
  return `Trial Balance (${badge}): Debits ${money(tb.totalDebitCents)}, Credits ${money(tb.totalCreditCents)}. ${lines.join(' | ')}`;
}

/** Formats a compact live balance sheet. */
export function formatBalanceSheetReply(books: Books): string {
  const bs = buildBalanceSheet(books.trialBalance());
  return `Balance Sheet: Assets ${money(bs.totalAssetsCents)}, Liabilities ${money(bs.totalLiabilitiesCents)}, Equity ${money(bs.totalEquityCents)}.`;
}

/** Lists open / unapproved proposals waiting in the review queue. */
export function formatPendingReply(books: Books): string {
  const open = books.proposals('open');
  if (open.length === 0) return 'No pending or unapproved proposals in the queue.';
  const items = open.slice(0, 12).map((p) => `#${String(p.id)} ${p.entry.date} ${p.entry.memo}`);
  return `${String(open.length)} pending/unapproved proposal(s): ${items.join('; ')}`;
}

function matchesAny(lower: string, needles: readonly string[]): boolean {
  return needles.some((n) => lower.includes(n));
}

/** Returns a deterministic books answer when the prompt matches a known ledger question. */
export function answerBooksChat(prompt: string, books: Books): { readonly toolCalled: string; readonly reply: string } | null {
  const lower = prompt.trim().toLowerCase();
  if (matchesAny(lower, ['trial balance'])) return { toolCalled: 'reports.trialBalance', reply: formatTrialBalanceReply(books) };
  if (matchesAny(lower, ['balance sheet'])) return { toolCalled: 'reports.balanceSheet', reply: formatBalanceSheetReply(books) };
  if (matchesAny(lower, ['cash balance', 'bank balance']) || lower === 'cash' || lower.includes('my cash')) {
    return { toolCalled: 'reports.cashBalance', reply: formatCashBalanceReply(books) };
  }
  if (matchesAny(lower, ['pending', 'unapproved', 'needs my review'])) return { toolCalled: 'proposals.pending', reply: formatPendingReply(books) };
  if (matchesAny(lower, ['income', 'profit', 'p&l'])) return { toolCalled: 'reports.incomeStatement', reply: formatNetIncomeReply(books) };
  return null;
}
