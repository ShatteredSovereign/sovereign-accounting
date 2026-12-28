/**
 * Recode the offset/category account on an open proposal before approval.
 * Original facts stay on the journal; the replacement stays unposted.
 */
import type { Books, EntryDraft, Proposal } from '../core/books.ts';
import { fail } from '../core/errors.ts';
import type { EntryContent } from '../core/events.ts';

function citesFrom(entry: EntryContent): EntryDraft['cites'] {
  return entry.cites.map((c) => ({
    source: c.source,
    ...(c.page === null ? {} : { page: c.page }),
    ...(c.line === null ? {} : { line: c.line }),
    ...(c.quote === null ? {} : { quote: c.quote }),
  }));
}

function offsetAccount(proposal: Proposal, bankAccounts: ReadonlySet<string>): string {
  const offset = proposal.entry.lines.find((l) => !bankAccounts.has(l.account));
  if (offset === undefined) fail('INVALID_INPUT', `proposal:${proposal.id} has no category line to edit`);
  return offset.account;
}

function bankAccountNumbers(books: Books): Set<string> {
  return new Set(books.accounts().filter((a) => a.class === 'A' && /cash|checking|bank|savings/i.test(a.name)).map((a) => a.number));
}

function rewriteOffset(entry: EntryContent, fromAccount: string, toAccount: string): EntryDraft['lines'] {
  return entry.lines.map((l) => ({
    account: l.account === fromAccount ? toAccount : l.account,
    amountCents: BigInt(l.amountCents),
    ...(l.memo === null ? {} : { memo: l.memo }),
  }));
}

/** Replaces the category/offset account on an open proposal. Never signs or posts. */
export function recodeProposalCategory(
  books: Books,
  input: { readonly proposalId: number; readonly targetAccount: string; readonly by: string },
): { readonly replacementProposalId: number; readonly targetAccount: string } {
  if (!books.accounts().some((a) => a.number === input.targetAccount)) {
    fail('NOT_FOUND', `no account ${input.targetAccount}`);
  }
  const prop = books.proposal(input.proposalId);
  if (prop.postedAs !== null) fail('INVALID_INPUT', `proposal:${input.proposalId} is already posted`);
  const banks = bankAccountNumbers(books);
  if (banks.size === 0) books.accounts().filter((a) => a.class === 'A').forEach((a) => banks.add(a.number));
  const current = offsetAccount(prop, banks);
  if (current === input.targetAccount) {
    return { replacementProposalId: prop.id, targetAccount: input.targetAccount };
  }
  const replacement = books.propose({
    date: prop.entry.date,
    memo: prop.entry.memo,
    kind: prop.entry.kind,
    lines: rewriteOffset(prop.entry, current, input.targetAccount),
    cites: citesFrom(prop.entry),
  }, input.by);
  books.supersedeProposal(prop.id, replacement.id, input.by);
  return { replacementProposalId: replacement.id, targetAccount: input.targetAccount };
}
