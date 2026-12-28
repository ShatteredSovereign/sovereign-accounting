/**
 * CPA prior-period and close exception report. Compares every posted entry's
 * effective_date with immutable recorded_at and milestone snapshots.
 */
import { readPeriodLockState } from './books-lock.ts';
import { daysBetween, evaluateDateGuardrails } from './close-guardrails.ts';
import { listMilestoneSnapshots } from './txn-packet.ts';
import { big, num, str, type Store } from './store.ts';

/** One late or drifted entry surfaced for the CPA. */
export interface CloseExceptionEntry {
  readonly entryId: number;
  readonly proposalId: number;
  readonly packetId: string | null;
  readonly effectiveDate: string;
  readonly recordedAt: string;
  readonly actor: string;
  readonly seatId: string | null;
  readonly amountCents: string;
  readonly kind: string;
  readonly memo: string;
}

/** Full prior-period and close exception report. */
export interface CloseExceptionReport {
  readonly asOfRecordedAt: string;
  readonly closedThrough: string | null;
  readonly unclosedPriorYears: readonly { readonly year: string; readonly entryCount: number }[];
  readonly lateBackdatedEntries: readonly CloseExceptionEntry[];
  readonly softCloseOverrides: readonly CloseExceptionEntry[];
  readonly periodReopenings: readonly { readonly throughDate: string; readonly by: string; readonly reason: string; readonly at: string }[];
  readonly postFilingDrift: readonly CloseExceptionEntry[];
  readonly retainedEarningsDeltaCents: string;
  readonly missingSupportPackets: readonly { readonly packetId: string; readonly proposalId: number }[];
}

interface PostedFact {
  readonly entryId: number;
  readonly proposalId: number;
  readonly packetId: string | null;
  readonly effectiveDate: string;
  readonly recordedAt: string;
  readonly journalSeq: number;
  readonly actor: string;
  readonly seatId: string | null;
  readonly amountCents: bigint;
  readonly kind: string;
  readonly memo: string;
}

function seatFromEnvelope(raw: string | null): string | null {
  if (raw === null) return null;
  try {
    const parsed = JSON.parse(raw) as { seat_id?: unknown };
    return typeof parsed.seat_id === 'string' ? parsed.seat_id : null;
  } catch {
    return null;
  }
}

function loadPostedFacts(store: Store): PostedFact[] {
  return store.all(
    `SELECT e.number, e.proposal_id, e.entry_date, e.kind, e.memo, e.debit_cents, e.journal_seq, j.ts, a.handle, p.packet_id, p.envelope
     FROM entries e
     JOIN journal j ON j.seq = e.journal_seq
     JOIN actors a ON a.id = e.posted_by
     LEFT JOIN txn_packets p ON p.proposal_id = e.proposal_id
     ORDER BY e.number`,
  ).map((row) => ({
    entryId: num(row.number),
    proposalId: num(row.proposal_id),
    packetId: row.packet_id === null || row.packet_id === undefined ? null : str(row.packet_id),
    effectiveDate: str(row.entry_date),
    recordedAt: str(row.ts),
    journalSeq: num(row.journal_seq),
    actor: str(row.handle),
    seatId: seatFromEnvelope(row.envelope === null || row.envelope === undefined ? null : str(row.envelope)),
    amountCents: big(row.debit_cents),
    kind: str(row.kind),
    memo: str(row.memo),
  }));
}

function toException(fact: PostedFact): CloseExceptionEntry {
  return {
    entryId: fact.entryId,
    proposalId: fact.proposalId,
    packetId: fact.packetId,
    effectiveDate: fact.effectiveDate,
    recordedAt: fact.recordedAt,
    actor: fact.actor,
    seatId: fact.seatId,
    amountCents: fact.amountCents.toString(),
    kind: fact.kind,
    memo: fact.memo,
  };
}

function unclosedPriorYears(facts: readonly PostedFact[], closedThrough: string | null, recordedAt: string): { year: string; entryCount: number }[] {
  const recordedYear = recordedAt.slice(0, 4);
  const counts = new Map<string, number>();
  for (const fact of facts) {
    const year = fact.effectiveDate.slice(0, 4);
    if (year >= recordedYear) continue;
    const yearEnd = `${year}-12-31`;
    if (closedThrough !== null && closedThrough >= yearEnd) continue;
    counts.set(year, (counts.get(year) ?? 0) + 1);
  }
  return [...counts.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([year, entryCount]) => ({ year, entryCount }));
}

function retainedEarningsNow(store: Store): bigint {
  const rows = store.all(
    `SELECT a.class, l.amount_cents FROM lines l JOIN accounts a ON a.id = l.account_id WHERE a.class = 'E'`,
  );
  return rows.reduce((sum, row) => sum + big(row.amount_cents), 0n);
}

function isLateBackdate(fact: PostedFact): boolean {
  const result = evaluateDateGuardrails({ effectiveDate: fact.effectiveDate, recordedAt: fact.recordedAt });
  return result.warnings.some((w) => w.code === 'CROSS_MONTH_BACKDATE' || w.code === 'CROSS_YEAR_BACKDATE');
}

function isSoftCloseOverride(fact: PostedFact, closedThrough: string | null): boolean {
  if (closedThrough === null) return false;
  if (fact.effectiveDate > closedThrough) return false;
  return fact.kind === 'adjusting' || fact.kind === 'reversing';
}

function driftAfterSnapshot(facts: readonly PostedFact[], latest: { throughDate: string; journalSeq: number } | undefined): CloseExceptionEntry[] {
  if (latest === undefined) return [];
  return facts.filter((fact) => fact.effectiveDate <= latest.throughDate && fact.journalSeq > latest.journalSeq).map(toException);
}

function retainedEarningsDelta(store: Store, latest: { retainedEarningsCents: bigint } | undefined): string {
  if (latest === undefined) return '0';
  return (retainedEarningsNow(store) - latest.retainedEarningsCents).toString();
}

/** Build the CPA close-exception report from posted entries, locks and snapshots. */
export function buildCloseExceptionReport(store: Store, recordedAt: string): CloseExceptionReport {
  const lock = readPeriodLockState(store);
  const facts = loadPostedFacts(store);
  const snapshots = listMilestoneSnapshots(store);
  const latest = snapshots[snapshots.length - 1];
  return {
    asOfRecordedAt: recordedAt,
    closedThrough: lock.closedThrough,
    unclosedPriorYears: unclosedPriorYears(facts, lock.closedThrough, recordedAt),
    lateBackdatedEntries: facts.filter(isLateBackdate).map(toException),
    softCloseOverrides: facts.filter((fact) => isSoftCloseOverride(fact, lock.closedThrough)).map(toException),
    periodReopenings: lock.history.filter((event) => event.action === 'reopen').map((event) => ({
      throughDate: event.throughDate, by: event.by, reason: event.reason, at: event.at,
    })),
    postFilingDrift: driftAfterSnapshot(facts, latest),
    retainedEarningsDeltaCents: retainedEarningsDelta(store, latest),
    missingSupportPackets: store.all(
      'SELECT packet_id, proposal_id FROM txn_packets WHERE missing_support = 1 ORDER BY id',
    ).map((row) => ({ packetId: str(row.packet_id), proposalId: num(row.proposal_id) })),
  };
}

/** Days between an entry date and its recording date, exported for tests. */
export function entryAgeDays(effectiveDate: string, recordedAt: string): number {
  return daysBetween(effectiveDate, recordedAt.slice(0, 10));
}
