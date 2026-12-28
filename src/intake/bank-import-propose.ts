/**
 * Propose imported bank rows with duplicate skipping and deterministic COA categorization.
 * Nothing is posted; a human still reviews and approves every proposal.
 */
import type { Books, EntryDraft } from '../core/books.ts';
import { cardProfileKeepsParsedSigns, detectCardSignConvention, ledgerAmountForIntakeAccount } from './card-sign.ts';
import { categorizeTransaction } from '../rules/categorization.ts';
import { buildBankImportRules, ensureBankImportFallback } from '../rules/bank-import-rules.ts';
import {
  collectExistingBankTxnKeys,
  duplicateSkipWarning,
  isDuplicateBankTxn,
  rememberBankTxn,
  type BankFingerprintInput,
} from './bank-fingerprint.ts';

/** One parsed statement row ready to propose. */
export interface BankImportRow {
  readonly date: string;
  readonly description: string;
  readonly amountCents: bigint;
  readonly fitId?: string;
}

/** Options for proposing a bank import batch. */
export interface BankImportProposeOpts {
  readonly bankAccount: string;
  readonly sourceNo: string;
  readonly actor: string;
  readonly profile?: string;
}

/** Outcome of proposing a bank import batch. */
export interface BankImportProposeResult {
  readonly proposedIds: readonly number[];
  readonly skippedDuplicateCount: number;
  readonly warning: string | null;
}

function ensureBankAccount(books: Books, bankAccount: string, actor: string): void {
  if (!books.accounts().some((a) => a.number === bankAccount)) {
    books.addAccount({ number: bankAccount, name: 'Checking / Bank', class: 'A' }, actor);
  }
}

function ledgerCentsForRow(books: Books, row: BankImportRow, opts: BankImportProposeOpts, rows: readonly BankImportRow[]): bigint {
  const accountClass = books.accounts().find((a) => a.number === opts.bankAccount)?.class ?? 'A';
  const profile = opts.profile ?? 'generic';
  const convention = cardProfileKeepsParsedSigns(profile, 'auto')
    ? 'charge-negative'
    : detectCardSignConvention(rows.map((r) => ({ amountCents: r.amountCents, description: r.description })));
  return ledgerAmountForIntakeAccount(row.amountCents, accountClass, profile, convention);
}

function fingerprintOf(row: BankImportRow, bankAccount: string, ledgerCents: bigint): BankFingerprintInput {
  return {
    date: row.date,
    amountCents: ledgerCents,
    description: row.description,
    account: bankAccount,
    ...(row.fitId === undefined || row.fitId.trim() === '' ? {} : { fitId: row.fitId }),
  };
}

function draftForRow(
  books: Books,
  row: BankImportRow,
  ctx: { readonly opts: BankImportProposeOpts; readonly ledgerCents: bigint; readonly rules: ReturnType<typeof buildBankImportRules> },
): EntryDraft {
  const fallback = ensureBankImportFallback(books, ctx.opts.actor);
  const categorized = categorizeTransaction({
    date: row.date,
    description: row.description || 'Imported bank transaction',
    amountCents: ctx.ledgerCents,
    bankAccount: ctx.opts.bankAccount,
    fallbackOffsetAccount: fallback,
    source: ctx.opts.sourceNo,
    line: 1,
  }, ctx.rules);
  const fitId = row.fitId?.trim() ?? '';
  if (fitId === '') return categorized.draft;
  return {
    ...categorized.draft,
    lines: categorized.draft.lines.map((line) => (
      line.account === ctx.opts.bankAccount ? { ...line, memo: `fitId:${fitId}` } : line
    )),
  };
}

/** Proposes non-duplicate bank rows, auto-categorizing against the active Chart of Accounts. */
export function proposeBankImportRows(
  books: Books,
  rows: readonly BankImportRow[],
  opts: BankImportProposeOpts,
): BankImportProposeResult {
  ensureBankAccount(books, opts.bankAccount, opts.actor);
  const rules = buildBankImportRules(books, opts.actor);
  const existing = collectExistingBankTxnKeys(books, opts.bankAccount);
  const proposedIds: number[] = [];
  let skippedDuplicateCount = 0;
  for (const row of rows) {
    if (row.amountCents === 0n) continue;
    const ledgerCents = ledgerCentsForRow(books, row, opts, rows);
    const fp = fingerprintOf(row, opts.bankAccount, ledgerCents);
    if (isDuplicateBankTxn(existing, fp)) {
      skippedDuplicateCount += 1;
      continue;
    }
    proposedIds.push(books.propose(draftForRow(books, row, { opts, ledgerCents, rules }), opts.actor).id);
    rememberBankTxn(existing, fp);
  }
  return { proposedIds, skippedDuplicateCount, warning: duplicateSkipWarning(skippedDuplicateCount) };
}
