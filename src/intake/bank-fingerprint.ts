/**
 * Deterministic bank-transaction fingerprints for CSV / OFX / QBO re-import protection.
 * A fingerprint is date + amountCents + normalized description + account, plus FITID when present.
 */
import type { Books, Proposal } from '../core/books.ts';

/** One imported bank row used to compute a duplicate fingerprint. */
export interface BankFingerprintInput {
  readonly date: string;
  readonly amountCents: bigint;
  readonly description: string;
  readonly account: string;
  readonly fitId?: string;
}

/** Strips categorization suffixes so queued proposal memos still match the original statement text. */
export function descriptionFromProposalMemo(memo: string): string {
  return memo.replace(/\s+\[(?:rule:[^\]]+|ambiguous rule match)\]\s*$/i, '').trim();
}

/** Lowercases, strips punctuation, and collapses whitespace so CSV/OFX/QBO memos compare equal. */
export function normalizeBankDescription(raw: string): string {
  return descriptionFromProposalMemo(raw).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().replace(/\s+/g, ' ');
}

/** Content fingerprint shared across CSV, OFX, and QBO for the same economic event. */
export function bankTxnContentKey(input: BankFingerprintInput): string {
  return [input.date, input.amountCents.toString(), normalizeBankDescription(input.description), input.account].join('|');
}

/** FITID fingerprint used when an OFX/QBO row carries a bank-assigned id. */
export function bankTxnFitKey(account: string, fitId: string): string {
  return `fit:${account}|${fitId.trim()}`;
}

/** All lookup keys for one imported row (content key, plus FITID key when present). */
export function bankTxnLookupKeys(input: BankFingerprintInput): string[] {
  const keys = [bankTxnContentKey(input)];
  const fitId = input.fitId?.trim() ?? '';
  if (fitId !== '') keys.push(bankTxnFitKey(input.account, fitId));
  return keys;
}

function bankLineCents(proposal: Proposal, bankAccount: string): bigint | null {
  const line = proposal.entry.lines.find((l) => l.account === bankAccount);
  return line === undefined ? null : BigInt(line.amountCents);
}

function fitIdFromProposal(proposal: Proposal): string | undefined {
  for (const cite of proposal.entry.cites) {
    const quote = cite.quote ?? '';
    if (quote.startsWith('fitId:')) return quote.slice('fitId:'.length);
  }
  for (const line of proposal.entry.lines) {
    const memo = line.memo ?? '';
    if (memo.startsWith('fitId:')) return memo.slice('fitId:'.length);
  }
  return undefined;
}

function addProposalKeys(keys: Set<string>, proposal: Proposal, bankAccount: string): void {
  const amountCents = bankLineCents(proposal, bankAccount);
  if (amountCents === null) return;
  const fitId = fitIdFromProposal(proposal);
  for (const key of bankTxnLookupKeys({
    date: proposal.entry.date,
    amountCents,
    description: proposal.entry.memo,
    account: bankAccount,
    ...(fitId === undefined ? {} : { fitId }),
  })) {
    keys.add(key);
  }
}

/** Fingerprints already present on open proposals and posted ledger entries for this bank account. */
export function collectExistingBankTxnKeys(books: Books, bankAccount: string): Set<string> {
  const keys = new Set<string>();
  for (const proposal of [...books.proposals('open'), ...books.proposals('posted')]) {
    addProposalKeys(keys, proposal, bankAccount);
  }
  return keys;
}

/** True when any lookup key for this row is already queued or posted. */
export function isDuplicateBankTxn(existing: ReadonlySet<string>, input: BankFingerprintInput): boolean {
  return bankTxnLookupKeys(input).some((key) => existing.has(key));
}

/** Records every lookup key for a newly accepted row so later files in the same batch also skip it. */
export function rememberBankTxn(existing: Set<string>, input: BankFingerprintInput): void {
  for (const key of bankTxnLookupKeys(input)) existing.add(key);
}

/** Visible warning copy for skipped duplicates. */
export function duplicateSkipWarning(skippedCount: number): string | null {
  if (skippedCount <= 0) return null;
  const noun = skippedCount === 1 ? 'transaction' : 'transactions';
  return `Skipped ${String(skippedCount)} duplicate ${noun} already in queue/ledger`;
}
