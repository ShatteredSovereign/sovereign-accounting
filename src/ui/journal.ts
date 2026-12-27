/**
 * Manual journal-entry posting for the loopback UI. Amounts stay bigint cents.
 */
import { Books, parseMoney, type EntryDraft } from '../core/index.ts';
import { fail } from '../core/errors.ts';
import { addNoteSource } from '../recode/index.ts';

/** One debit/credit line from the browser journal form. */
export interface JournalFormLine {
  readonly account: string;
  readonly debit: string;
  readonly credit: string;
}

function moneyOrZero(raw: string): bigint {
  const trimmed = raw.trim();
  return trimmed === '' ? 0n : parseMoney(trimmed);
}

function assertOneSidedAmount(debit: bigint, credit: bigint): void {
  if (debit < 0n || credit < 0n) fail('INVALID_INPUT', 'journal amounts must be zero or positive');
  if (debit !== 0n && credit !== 0n) fail('INVALID_INPUT', 'a journal line cannot have both debit and credit');
  if (debit === 0n && credit === 0n) fail('INVALID_INPUT', 'a journal line needs a debit or a credit');
}

function lineAmount(line: JournalFormLine): bigint {
  const debit = moneyOrZero(line.debit);
  const credit = moneyOrZero(line.credit);
  assertOneSidedAmount(debit, credit);
  return debit !== 0n ? debit : -credit;
}

function firstHuman(books: Books): string {
  const human = books.actors().find((a) => a.kind === 'human');
  if (human !== undefined) return human.handle;
  books.addActor({ handle: 'owner', kind: 'human', displayName: 'Owner' }, 'system');
  return 'owner';
}

/** Posts a balanced journal entry from the UI form and returns the new entry number. */
export function postUiJournalEntry(
  books: Books,
  input: { readonly date: string; readonly memo: string; readonly citation: string; readonly lines: readonly JournalFormLine[] },
): { readonly proposalId: number; readonly entryNumber: number } {
  if (input.lines.length < 2) fail('UNBALANCED', 'an entry needs at least two lines');
  const actor = firstHuman(books);
  const note = input.citation.trim() === '' ? input.memo : input.citation;
  const source = addNoteSource(books, note, actor);
  const draft: EntryDraft = {
    date: input.date,
    memo: input.memo,
    lines: input.lines.map((l) => ({ account: l.account, amountCents: lineAmount(l) })),
    cites: [{ source, quote: note.split('\n')[0] ?? note }],
  };
  const prop = books.propose(draft, actor);
  const subj = books.subject(`proposal:${String(prop.id)}`);
  books.sign({ subject: subj.ref, role: 'approver', statement: 'Posted from local UI journal form', contentHash: subj.contentHash }, actor);
  return { proposalId: prop.id, entryNumber: books.post(prop.id, actor).number };
}
