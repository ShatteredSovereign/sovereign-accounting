/**
 * Deterministic XLSX edit diffing and proposal generation (ADR 0004, ADR 0008).
 * Refuses tampered formula/total cells and posted-row edits; converts valid edits
 * into new Proposals (never silent direct posting).
 */
import type { Books, Proposal } from '../core/books.ts';
import { fail } from '../core/errors.ts';
import { parseMoney } from '../core/money.ts';
import { formatCentsDecimal } from '../export/sanitize.ts';
import { scanUntrustedText } from '../security/sanitizer.ts';
import {
  computeWorkspaceFingerprint,
  hashEntryRow,
  readXlsxSheets,
  type ParsedWorkbookSheets,
  type XlsxRowBaseline,
} from './workbook.ts';
import type { ParsedXlsxCell } from './xml.ts';
import type { ZipReadLimits } from './zip.ts';

/** One valid accountant edit detected in an editable proposal row. */
export interface XlsxRowChange {
  readonly rowKey: string;
  readonly proposalId: number;
  readonly lineIndex: number;
  readonly oldAccount: string;
  readonly newAccount: string;
  readonly oldAmountCents: bigint;
  readonly newAmountCents: bigint;
  readonly oldMemo: string;
  readonly newMemo: string;
}

/** One refused edit (tampered formula/total cell or immutable posted entry). */
export interface XlsxRefusedEdit {
  readonly location: string;
  readonly reason: string;
}

/** Deterministic diff report produced by diffXlsxEdits. */
export interface XlsxDiffReport {
  readonly workspaceFingerprint: string;
  readonly changes: readonly XlsxRowChange[];
  readonly refusedEdits: readonly XlsxRefusedEdit[];
  readonly unchangedCount: number;
}

function checkFormulaTotals(parsed: ParsedWorkbookSheets): XlsxRefusedEdit[] {
  const refused: XlsxRefusedEdit[] = [];
  const totalRow = parsed.trialBalance[parsed.trialBalance.length - 1];
  const debitCell = totalRow?.[3];
  const creditCell = totalRow?.[4];
  const debitBad =
    debitCell?.formula !== parsed.meta.tbTotalDebitFormula ||
    debitCell.value !== parsed.meta.tbTotalDebitValue;
  const creditBad =
    creditCell?.formula !== parsed.meta.tbTotalCreditFormula ||
    creditCell.value !== parsed.meta.tbTotalCreditValue;
  if (debitBad) {
    refused.push({ location: 'Trial_Balance!TOTAL_DEBIT', reason: 'edits to formula/total cells are refused' });
  }
  if (creditBad) {
    refused.push({ location: 'Trial_Balance!TOTAL_CREDIT', reason: 'edits to formula/total cells are refused' });
  }
  return refused;
}

function buildRowMap(rows: readonly (readonly ParsedXlsxCell[])[]): ReadonlyMap<string, readonly ParsedXlsxCell[]> {
  const map = new Map<string, readonly ParsedXlsxCell[]>();
  for (let i = 1; i < rows.length; i += 1) {
    const r = rows[i];
    const key = r?.[0]?.value;
    if (r !== undefined && key !== undefined && key !== '') map.set(key, r);
  }
  return map;
}

function inspectBaselineRow(
  base: XlsxRowBaseline,
  edited: readonly ParsedXlsxCell[] | undefined,
  changes: XlsxRowChange[],
  refused: XlsxRefusedEdit[],
): boolean {
  if (edited === undefined) {
    refused.push({ location: `Entries!${base.rowKey}`, reason: 'baseline row deleted from workbook' });
    return false;
  }
  const newAccount = (edited[4]?.value ?? '').trim();
  const newAmtCents = parseMoney((edited[5]?.value ?? '').trim());
  const normalizedAmtDec = formatCentsDecimal(newAmtCents);
  const newMemo = scanUntrustedText(edited[6]?.value ?? '').cleanText;
  if (hashEntryRow(newAccount, normalizedAmtDec, newMemo) === base.rowSha256) return true;
  if (!base.editable) {
    refused.push({ location: `Entries!${base.rowKey}`, reason: 'cannot edit an already-posted journal entry' });
    return false;
  }
  changes.push({
    rowKey: base.rowKey,
    proposalId: base.proposalId,
    lineIndex: base.lineIndex,
    oldAccount: base.account,
    newAccount,
    oldAmountCents: parseMoney(base.amountDecimal),
    newAmountCents: newAmtCents,
    oldMemo: base.memo,
    newMemo,
  });
  return false;
}

/** Deterministically diffs an edited .xlsx workbook against the open Books instance. */
export function diffXlsxEdits(
  books: Books,
  xlsxBytes: Uint8Array,
  limits?: ZipReadLimits,
): XlsxDiffReport {
  const parsed = readXlsxSheets(xlsxBytes, limits);
  const expectedFp = computeWorkspaceFingerprint(books);
  if (parsed.meta.workspaceFingerprint !== expectedFp) {
    fail('NOT_ALLOWED', 'workbook workspace fingerprint does not match the open books file');
  }
  const refused = checkFormulaTotals(parsed);
  const rowMap = buildRowMap(parsed.entries);
  const changes: XlsxRowChange[] = [];
  let unchangedCount = 0;
  for (const base of parsed.meta.rows) {
    const unchanged = inspectBaselineRow(base, rowMap.get(base.rowKey), changes, refused);
    if (unchanged) unchangedCount += 1;
  }
  return { workspaceFingerprint: expectedFp, changes, refusedEdits: refused, unchangedCount };
}

function groupChangesByProposal(changes: readonly XlsxRowChange[]): ReadonlyMap<number, readonly XlsxRowChange[]> {
  const grouped = new Map<number, XlsxRowChange[]>();
  for (const ch of changes) {
    const arr = grouped.get(ch.proposalId) ?? [];
    arr.push(ch);
    grouped.set(ch.proposalId, arr);
  }
  return grouped;
}

/**
 * Applies valid accountant edits from an edited .xlsx workbook by creating NEW Proposals
 * (never silent direct posting, ADR 0004 & ADR 0008). Fails closed on any refused edit.
 */
function mapLineWithEdit(
  line: Proposal['entry']['lines'][number],
  ch: XlsxRowChange | undefined,
) {
  if (ch !== undefined) {
    return { account: ch.newAccount, amountCents: ch.newAmountCents, memo: ch.newMemo };
  }
  const base = { account: line.account, amountCents: BigInt(line.amountCents) };
  return line.memo === null ? base : { ...base, memo: line.memo };
}

function mapProposalCite(c: Proposal['entry']['cites'][number]) {
  return {
    source: c.source,
    ...(c.page === null ? {} : { page: c.page }),
    ...(c.line === null ? {} : { line: c.line }),
    ...(c.quote === null ? {} : { quote: c.quote }),
  };
}

function buildProposalDraftFromEdits(orig: Proposal, rowChanges: readonly XlsxRowChange[]) {
  const editByLine = new Map(rowChanges.map((c) => [c.lineIndex, c]));
  const lines = orig.entry.lines.map((l, idx) => mapLineWithEdit(l, editByLine.get(idx)));
  const cites = orig.entry.cites.map(mapProposalCite);
  return {
    date: orig.entry.date,
    kind: orig.entry.kind,
    memo: `[xlsx-edit of P-${String(orig.id)}] ${orig.entry.memo}`,
    lines,
    cites,
  };
}

/**
 * Applies valid accountant edits from an edited .xlsx workbook by creating NEW Proposals
 * (never silent direct posting, ADR 0004 & ADR 0008). Fails closed on any refused edit.
 */
export function importXlsxEdits(
  books: Books,
  xlsxBytes: Uint8Array,
  by: string,
  limits?: ZipReadLimits,
): { readonly diff: XlsxDiffReport; readonly createdProposals: readonly Proposal[] } {
  const diff = diffXlsxEdits(books, xlsxBytes, limits);
  if (diff.refusedEdits.length > 0) {
    const summary = diff.refusedEdits.map((r) => `${r.location}: ${r.reason}`).join('; ');
    fail('NOT_ALLOWED', `refused workbook edits: ${summary}`);
  }
  const grouped = groupChangesByProposal(diff.changes);
  const createdProposals: Proposal[] = [];
  for (const [proposalId, rowChanges] of grouped.entries()) {
    const draft = buildProposalDraftFromEdits(books.proposal(proposalId), rowChanges);
    createdProposals.push(books.propose(draft, by));
  }
  return { diff, createdProposals };
}
