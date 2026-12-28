/**
 * Auto-draft balanced PROPOSED correcting AJEs. Nothing is posted here.
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Books } from '../core/books.ts';
import { fail } from '../core/errors.ts';
import { formatMoney } from '../core/money.ts';
import { isFixedAssetAccount, isSuspenseAccount, resolveForensicReAccount } from './forensic-classify.ts';
import type { ForensicAccount, ForensicAjeProposal, ForensicFinding } from './forensic-types.ts';

function line(account: string, amountCents: bigint, memo: string): ForensicAjeProposal['lines'][number] {
  return { account, amountCents, memo };
}

function proposal(finding: ForensicFinding, date: string, memo: string, lines: ForensicAjeProposal['lines']): ForensicAjeProposal {
  return { findingId: finding.id, date, memo, isAje: true, status: 'PROPOSED', lines };
}

function capexAje(finding: ForensicFinding, accounts: readonly ForensicAccount[], date: string): ForensicAjeProposal | null {
  const asset = accounts.find(isFixedAssetAccount);
  if (asset === undefined) return null;
  const memo = `[PROPOSED AJE][is_aje:true] Capitalize ${finding.account} to ${asset.number}`;
  return proposal(finding, date, memo, [
    line(asset.number, finding.varianceCents, 'Capitalize previously expensed asset'),
    line(finding.account, -finding.varianceCents, 'Reverse expense capitalization'),
  ]);
}

function reAje(finding: ForensicFinding, accounts: readonly ForensicAccount[], date: string): ForensicAjeProposal | null {
  const re = resolveForensicReAccount(accounts);
  const suspense = accounts.find(isSuspenseAccount);
  if (re === null || suspense === undefined) return null;
  const memo = `[PROPOSED AJE][is_aje:true] Retained earnings tie-out ${formatMoney(finding.varianceCents)}`;
  return proposal(finding, date, memo, [
    line(re.number, finding.varianceCents, 'Align beginning retained earnings'),
    line(suspense.number, -finding.varianceCents, 'CPA review: RE rollforward break'),
  ]);
}

function suspenseAje(finding: ForensicFinding, accounts: readonly ForensicAccount[], date: string): ForensicAjeProposal | null {
  const re = resolveForensicReAccount(accounts);
  if (re === null) return null;
  const memo = `[PROPOSED AJE][is_aje:true] Reclass suspense ${finding.account}`;
  return proposal(finding, date, memo, [
    line(re.number, finding.varianceCents, 'Temporary suspense reclass pending client reply'),
    line(finding.account, -finding.varianceCents, 'Clear uncategorized suspense'),
  ]);
}

function draftOne(finding: ForensicFinding, accounts: readonly ForensicAccount[], date: string): ForensicAjeProposal | null {
  if (finding.kind === 'expensed_capex') return capexAje(finding, accounts, date);
  if (finding.kind === 're_break') return reAje(finding, accounts, date);
  if (finding.kind === 'suspense_balance') return suspenseAje(finding, accounts, date);
  return null;
}

/** Build PROPOSED AJEs for deterministic findings only. */
export function draftForensicAjeProposals(
  findings: readonly ForensicFinding[],
  accounts: readonly ForensicAccount[],
  date: string,
): ForensicAjeProposal[] {
  const out: ForensicAjeProposal[] = [];
  for (const finding of findings) {
    if (!finding.deterministicAje) continue;
    const drafted = draftOne(finding, accounts, date);
    if (drafted !== null) out.push(drafted);
  }
  return out;
}

function firstSource(books: Books, actor: string): string {
  const sources = books.sources();
  const first = sources[0];
  if (first !== undefined) return first.displayNo;
  const dir = mkdtempSync(join(tmpdir(), 'sa-forensic-'));
  try {
    const filePath = join(dir, 'forensic-aje-support.txt');
    writeFileSync(filePath, 'Forensic GL Cleanup proposed AJE support (synthetic workpaper).\n', 'utf8');
    return books.addSource({ path: filePath, provenance: 'firm' }, actor).displayNo;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function assertBalanced(proposalAje: ForensicAjeProposal): void {
  let sum = 0n;
  for (const item of proposalAje.lines) sum += item.amountCents;
  if (sum !== 0n) fail('UNBALANCED', `forensic AJE ${proposalAje.findingId} does not balance`);
}

/**
 * Stage drafted AJEs as open proposals in the Review Queue. Never signs or posts.
 */
export function stageForensicAjeProposals(
  books: Books,
  proposals: readonly ForensicAjeProposal[],
  actor: string,
): readonly number[] {
  if (proposals.length === 0) return [];
  const source = firstSource(books, actor);
  const openMemos = new Set(books.proposals('open').map((p) => p.entry.memo));
  const ids: number[] = [];
  for (const item of proposals) {
    assertBalanced(item);
    if (openMemos.has(item.memo)) continue;
    const proposed = books.propose({
      date: item.date,
      memo: item.memo,
      kind: 'adjusting',
      lines: item.lines.map((l) => ({ account: l.account, amountCents: l.amountCents, memo: l.memo })),
      cites: [{ source }],
    }, actor);
    ids.push(proposed.id);
  }
  return ids;
}
