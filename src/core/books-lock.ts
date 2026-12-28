/**
 * Persist and read Prior-Year Hard Lock / period-close state from the books journal.
 * Pure reconstruction plus the posting-time check; writes stay on Books so every lock
 * is a journal event that verify can replay.
 */
import { fail } from './errors.ts';
import type { Json } from './canonical.ts';
import type { ActorKind, EntryKind, EventType } from './events.ts';
import {
  assertPeriodAllowsEntry,
  closePeriod,
  reopenPeriod,
  createPeriodLockState,
  type PeriodLockEvent,
  type PeriodLockState,
} from './period-control.ts';

export type { PeriodLockState };
import { nextId } from './events.ts';
import { str, type Store } from './store.ts';
import { isoTimestamp } from './validate.ts';

/** Actor fields needed to authorize and record a period lock. */
export interface PeriodLockActor {
  readonly id: number;
  readonly handle: string;
  readonly kind: ActorKind;
}

type RecordLock = (actorId: number, type: EventType, ref: string, payload: Json) => void;

/** Store, actor, clock and journal writer used to persist a period lock. */
export interface BooksLockWrite {
  readonly store: Store;
  readonly actor: PeriodLockActor;
  readonly clock: () => string;
  readonly record: RecordLock;
}

function seatIdFromPayload(raw: string): string | null {
  let parsed: { seatId?: unknown };
  try {
    parsed = JSON.parse(raw) as { seatId?: unknown };
  } catch (err) {
    const detail = err instanceof Error ? err.message : 'payload is not JSON';
    fail('SCHEMA', `period lock journal payload is not JSON: ${detail}`);
  }
  return typeof parsed.seatId === 'string' && parsed.seatId.trim() !== '' ? parsed.seatId.trim() : null;
}

/** Rebuild the current lock state from append-only period_lock_events rows. */
export function readPeriodLockState(store: Store): PeriodLockState {
  const history: PeriodLockEvent[] = [];
  let closedThrough: string | null = null;
  const rows = store.all(
    `SELECT e.action, e.through_date, e.reason, e.recorded_at, a.handle, j.payload
     FROM period_lock_events e
     JOIN actors a ON a.id = e.actor_id
     JOIN journal j ON j.seq = e.journal_seq
     ORDER BY e.id`,
  );
  for (const r of rows) {
    const action = str(r.action) === 'reopen' ? 'reopen' : 'close';
    const throughDate = str(r.through_date);
    history.push({
      action,
      throughDate,
      by: str(r.handle),
      reason: str(r.reason),
      at: str(r.recorded_at),
      seatId: seatIdFromPayload(str(r.payload)),
    });
    closedThrough = action === 'reopen' ? (throughDate === 'OPEN' ? null : throughDate) : throughDate;
  }
  if (history.length === 0) return createPeriodLockState();
  return { closedThrough, history };
}

/** Refuse ordinary book/opening entries dated on or before the current close. */
export function assertBooksPeriodAllows(store: Store, entryDate: string, kind: EntryKind): void {
  assertPeriodAllowsEntry(readPeriodLockState(store), entryDate, kind);
}

function requireHumanLocker(actor: PeriodLockActor, verb: string): void {
  if (actor.kind !== 'human') {
    fail('NOT_ALLOWED', `${actor.handle} is registered as ${actor.kind}, not human; only humans ${verb} a period`);
  }
}

function lastLockEvent(state: PeriodLockState, action: string): PeriodLockEvent {
  const last = state.history[state.history.length - 1];
  if (last === undefined) fail('INVALID_INPUT', `period ${action} produced no lock event`);
  return last;
}

function writeLockEvent(ctx: BooksLockWrite, action: 'close' | 'reopen', last: PeriodLockEvent): PeriodLockState {
  const throughDate = last.throughDate;
  const payload: Json = {
    id: nextId(ctx.store, 'period_lock_events'),
    action,
    throughDate,
    actorId: ctx.actor.id,
    reason: last.reason,
    ...(last.seatId === null ? {} : { seatId: last.seatId }),
  };
  const type = action === 'close' ? 'period.closed' : 'period.reopened';
  ctx.record(ctx.actor.id, type, `lock:${throughDate}`, payload);
  return readPeriodLockState(ctx.store);
}

/** Close books through an ISO date. Human-only and append-only. */
export function closeBooksPeriod(
  ctx: BooksLockWrite,
  input: { throughDate: string; reason: string; seatId?: string },
): PeriodLockState {
  requireHumanLocker(ctx.actor, 'lock');
  const at = isoTimestamp(ctx.clock());
  const next = closePeriod(readPeriodLockState(ctx.store), {
    throughDate: input.throughDate, by: ctx.actor.handle, reason: input.reason, at,
    ...(input.seatId === undefined ? {} : { seatId: input.seatId }),
  });
  return writeLockEvent(ctx, 'close', lastLockEvent(next, 'close'));
}

/** Reopen a closed period back to an earlier cutoff (or fully open). Human-only. */
export function reopenBooksPeriod(
  ctx: BooksLockWrite,
  input: { newClosedThrough: string | null; reason: string; seatId?: string },
): PeriodLockState {
  requireHumanLocker(ctx.actor, 'reopen');
  const at = isoTimestamp(ctx.clock());
  const next = reopenPeriod(readPeriodLockState(ctx.store), {
    newClosedThrough: input.newClosedThrough, by: ctx.actor.handle, reason: input.reason, at,
    ...(input.seatId === undefined ? {} : { seatId: input.seatId }),
  });
  return writeLockEvent(ctx, 'reopen', lastLockEvent(next, 'reopen'));
}
