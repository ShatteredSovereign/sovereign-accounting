/**
 * Year-end close operations: plan, propose the closing entry, snapshot and lock.
 * Nothing here runs on a calendar tick; a human names the through-date.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { EntryDraft, Proposal } from './books-types.ts';
import type { CloseHost } from './books-close.ts';
import { asJournalJson, type Json } from './canonical.ts';
import { fail } from './errors.ts';
import { hashFile, toHex } from './hash.ts';
import { trialBalance } from './reports.ts';
import { num, str, type Store } from './store.ts';
import { nextSnapshotPayload } from './txn-packet.ts';
import { isoDate } from './validate.ts';
import {
  planYearEndClose,
  profitAndLossIsClosed,
  resolveRetainedEarningsAccount,
  type YearEndClosePlan,
} from './year-end-close.ts';

function postedEntryNumber(store: Store, proposalId: number): number | null {
  const row = store.get('SELECT number FROM entries WHERE proposal_id = ?', proposalId);
  return row === undefined ? null : num(row.number);
}

function closeWorkpaperSource(host: CloseHost, throughDate: string, by: string, plan: YearEndClosePlan): string {
  mkdirSync(join(host.dir, 'sources'), { recursive: true });
  const path = join(host.dir, `year-end-close-${throughDate}.txt`);
  const body = [
    `Year-end close through ${throughDate}`,
    `Net income cents: ${plan.netIncomeCents.toString()}`,
    `Retained earnings account: ${plan.retainedEarningsAccount}`,
    ...plan.lines.map((l) => `${l.account} ${l.amountCents.toString()}`),
    '',
  ].join('\n');
  writeFileSync(path, body);
  try {
    return host.addSource({ path, provenance: 'firm' }, by).displayNo;
  } catch (err) {
    const existing = host.sourceBySha256(toHex(hashFile(path).sha256));
    if (existing !== null) return existing.displayNo;
    throw err;
  }
}

/** Plan a year-end close for an arbitrary through-date. Does not lock or post. */
export function planBooksYearEndClose(
  host: CloseHost,
  input: { throughDate: string; retainedEarningsAccount?: string },
): YearEndClosePlan {
  const throughDate = isoDate(input.throughDate, 'through');
  const re = resolveRetainedEarningsAccount(host.accounts(), input.retainedEarningsAccount);
  return planYearEndClose({
    trialBalance: trialBalance(host.store, throughDate),
    throughDate,
    retainedEarningsAccount: re,
  });
}

function closingDraft(plan: YearEndClosePlan, source: string): EntryDraft {
  return {
    date: plan.throughDate,
    memo: `Year-end close through ${plan.throughDate}: net income ${plan.netIncomeCents.toString()} cents to ${plan.retainedEarningsAccount}`,
    kind: 'adjusting',
    lines: plan.lines.map((l) => ({ account: l.account, amountCents: l.amountCents })),
    cites: [{ source }],
    confirmBackdate: true,
  };
}

/** Propose the closing entry (when P&L is still open) for a human to sign and post. */
export function proposeYearEndClose(
  host: CloseHost,
  input: { throughDate: string; retainedEarningsAccount?: string; source?: string },
  by: string,
): { plan: YearEndClosePlan; proposal: Proposal | null; source: string | null } {
  const actor = host.actor(by);
  if (actor.kind !== 'human') fail('NOT_ALLOWED', `${actor.handle} is registered as ${actor.kind}, not human; only humans close a year`);
  const plan = planBooksYearEndClose(host, input);
  if (plan.lines.length === 0) return { plan, proposal: null, source: input.source ?? null };
  const source = input.source ?? closeWorkpaperSource(host, plan.throughDate, by, plan);
  return { plan, proposal: host.propose(closingDraft(plan, source), by), source };
}

function snapshotTrialBalanceJson(host: CloseHost, throughDate: string): Json {
  const tb = trialBalance(host.store, throughDate);
  return {
    asOf: tb.asOf,
    balanced: tb.balanced,
    totalDebitCents: tb.totalDebitCents.toString(),
    totalCreditCents: tb.totalCreditCents.toString(),
    rows: tb.rows.map((r) => ({
      account: r.account,
      name: r.name,
      class: r.class,
      balanceCents: r.balanceCents.toString(),
    })),
  };
}

function retainedEarningsBalance(host: CloseHost, account: string, throughDate: string): bigint {
  const row = trialBalance(host.store, throughDate).rows.find((r) => r.account === account);
  return row === undefined ? 0n : -row.balanceCents;
}

function recoveredCloseNetIncome(host: CloseHost, throughDate: string, reAccount: string): bigint {
  const row = host.store.get(
    `SELECT p.payload FROM entries e JOIN proposals p ON p.id = e.proposal_id
     WHERE e.entry_date = ? AND e.memo LIKE 'Year-end close through %' ORDER BY e.number DESC LIMIT 1`,
    throughDate,
  );
  if (!row) return 0n;
  const entry = JSON.parse(str(row.payload)) as { lines: { account: string; amountCents: string }[] };
  const reLine = entry.lines.find((l) => l.account === reAccount);
  return reLine === undefined ? 0n : -BigInt(reLine.amountCents);
}

function assertReadyToFinalize(host: CloseHost, throughDate: string, closingProposalId: number | undefined): void {
  const tb = trialBalance(host.store, throughDate);
  if (!profitAndLossIsClosed(tb)) {
    fail('CONFLICT', `revenue and expense accounts are not zero as of ${throughDate}; post the closing entry first`);
  }
  if (closingProposalId !== undefined && postedEntryNumber(host.store, closingProposalId) === null) {
    fail('CONFLICT', `closing proposal:${String(closingProposalId)} is not posted`);
  }
}

/**
 * After the closing entry is posted (or P&L is already zero), record the milestone
 * snapshot and lock the period through the chosen date. Never runs on a calendar tick.
 */
export function finalizeYearEndClose(
  host: CloseHost,
  input: { throughDate: string; reason: string; retainedEarningsAccount?: string; closingProposalId?: number; netIncomeCents?: bigint },
  by: string,
): { snapshotId: string; closedThrough: string | null; netIncomeCents: string; retainedEarningsCents: string } {
  const actor = host.actor(by);
  if (actor.kind !== 'human') fail('NOT_ALLOWED', `${actor.handle} is registered as ${actor.kind}, not human; only humans close a year`);
  const throughDate = isoDate(input.throughDate, 'through');
  if (input.reason.trim() === '') fail('INVALID_INPUT', 'year-end close needs a non-empty reason');
  const re = resolveRetainedEarningsAccount(host.accounts(), input.retainedEarningsAccount);
  assertReadyToFinalize(host, throughDate, input.closingProposalId);
  const payload = nextSnapshotPayload(host.store, {
    throughDate,
    trialBalance: snapshotTrialBalanceJson(host, throughDate),
    retainedEarningsCents: retainedEarningsBalance(host, re, throughDate).toString(),
    netIncomeCents: (input.netIncomeCents ?? recoveredCloseNetIncome(host, throughDate, re)).toString(),
    closingProposalId: input.closingProposalId ?? null,
    actorId: actor.id,
  });
  host.record(actor.id, 'milestone.snapshotted', payload.snapshotId, asJournalJson(payload));
  const lock = host.closePeriod({ throughDate, reason: input.reason }, by);
  return {
    snapshotId: payload.snapshotId,
    closedThrough: lock.closedThrough,
    netIncomeCents: payload.netIncomeCents,
    retainedEarningsCents: payload.retainedEarningsCents,
  };
}
