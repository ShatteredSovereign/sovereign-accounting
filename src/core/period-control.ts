/**
 * Hard period locks (closed periods accept append-only adjusting/reversing entries only)
 * and atomic batch_id bulk rollback planning with idempotency protection (FM-018, FM-024).
 * Pure, zero-I/O logic using exact integer cents and ISO calendar dates.
 */
import type { EntryDraft } from './books-types.ts';
import { fail } from './errors.ts';
import type { EntryKind } from './events.ts';
import { isoDate } from './validate.ts';

/** One immutable record in a period-lock history log. */
export interface PeriodLockEvent {
  readonly action: 'close' | 'reopen';
  readonly throughDate: string;
  readonly by: string;
  readonly reason: string;
  readonly at: string;
  /** Firm seat that requested the lock, when the caller supplied one. */
  readonly seatId: string | null;
}

/** Current period-lock state with full append-only audit history. */
export interface PeriodLockState {
  readonly closedThrough: string | null;
  readonly history: readonly PeriodLockEvent[];
}

/** Versioned batch manifest tagging every entry created by one import or bulk reclassification. */
export interface BatchRecord {
  readonly batchId: string;
  readonly version: number;
  readonly label: string;
  readonly createdBy: string;
  readonly createdAt: string;
  readonly entryNumbers: readonly number[];
  readonly rolledBackAt: string | null;
}

/** Minimal books surface needed to draft reversing entries for a batch rollback. */
export interface BatchReversalBooks {
  draftReversal(entryNumber: number, input: { date: string; memo?: string }): EntryDraft;
}

/** Deterministic rollback plan containing balanced reversing EntryDrafts for an entire batch. */
export interface BatchRollbackPlan {
  readonly batchId: string;
  readonly rollbackDate: string;
  readonly entryNumbers: readonly number[];
  readonly drafts: readonly EntryDraft[];
}

/** Create an initial unlocked PeriodLockState. */
export function createPeriodLockState(): PeriodLockState {
  return { closedThrough: null, history: [] };
}

function optionalSeatId(seatId: string | undefined): string | null {
  if (seatId === undefined) return null;
  const trimmed = seatId.trim();
  return trimmed === '' ? null : trimmed;
}

/** Close periods through an ISO date (monotonically advancing when already closed). */
export function closePeriod(
  state: PeriodLockState,
  input: { throughDate: string; by: string; reason: string; at: string; seatId?: string },
): PeriodLockState {
  const throughDate = isoDate(input.throughDate);
  if (input.by.trim() === '' || input.reason.trim() === '') {
    fail('INVALID_INPUT', 'closePeriod requires non-empty actor handle and reason');
  }
  if (state.closedThrough !== null && throughDate < state.closedThrough) {
    fail('CONFLICT', `cannot move period close backwards from ${state.closedThrough} to ${throughDate}; use reopenPeriod`);
  }
  const event: PeriodLockEvent = {
    action: 'close',
    throughDate,
    by: input.by,
    reason: input.reason,
    at: input.at,
    seatId: optionalSeatId(input.seatId),
  };
  return { closedThrough: throughDate, history: [...state.history, event] };
}

/** Explicitly reopen periods back to a new earlier close date (or null), logged immutably. */
export function reopenPeriod(
  state: PeriodLockState,
  input: { newClosedThrough: string | null; by: string; reason: string; at: string; seatId?: string },
): PeriodLockState {
  if (state.closedThrough === null) fail('CONFLICT', 'no closed period exists to reopen');
  if (input.by.trim() === '' || input.reason.trim() === '') {
    fail('INVALID_INPUT', 'reopenPeriod requires non-empty actor handle and reason');
  }
  const nextDate = input.newClosedThrough === null ? null : isoDate(input.newClosedThrough);
  if (nextDate !== null && nextDate >= state.closedThrough) {
    fail('INVALID_INPUT', 'reopenPeriod newClosedThrough must be earlier than current closedThrough');
  }
  const event: PeriodLockEvent = {
    action: 'reopen',
    throughDate: nextDate ?? 'OPEN',
    by: input.by,
    reason: input.reason,
    at: input.at,
    seatId: optionalSeatId(input.seatId),
  };
  return { closedThrough: nextDate, history: [...state.history, event] };
}

/**
 * Enforce hard period locks on an entry date and kind.
 * Closed periods refuse ordinary 'book' and 'opening' entries; only append-only
 * 'adjusting' or 'reversing' entries are allowed on or before closedThrough.
 */
export function assertPeriodAllowsEntry(
  state: PeriodLockState,
  entryDate: string,
  kind: EntryKind,
): void {
  const date = isoDate(entryDate);
  if (state.closedThrough === null || date > state.closedThrough) return;
  if (kind === 'adjusting' || kind === 'reversing') return;
  fail(
    'NOT_ALLOWED',
    `period through ${state.closedThrough} is closed; entry on ${date} with kind "${kind}" refused (post an adjusting or reversing entry instead)`,
  );
}

/** Create a validated versioned BatchRecord for an import or bulk reclassification. */
export function createBatchRecord(input: {
  batchId: string;
  label: string;
  createdBy: string;
  createdAt: string;
  entryNumbers: readonly number[];
}): BatchRecord {
  if (!/^[A-Za-z0-9._-]{2,64}$/.test(input.batchId)) {
    fail('INVALID_INPUT', `invalid batchId "${input.batchId}"`);
  }
  if (input.entryNumbers.length === 0) {
    fail('INVALID_INPUT', 'batch record must reference at least one posted entry number');
  }
  const unique = [...new Set(input.entryNumbers)].sort((a, b) => a - b);
  if (unique.some((n) => !Number.isInteger(n) || n <= 0)) {
    fail('INVALID_INPUT', 'batch entry numbers must be positive integers');
  }
  return {
    batchId: input.batchId,
    version: 1,
    label: input.label,
    createdBy: input.createdBy,
    createdAt: input.createdAt,
    entryNumbers: unique,
    rolledBackAt: null,
  };
}

/**
 * Plan an atomic, append-only rollback for an entire batch_id by generating balanced
 * reversing EntryDrafts for every posted entry in the batch (FM-024 idempotency guard).
 */
export function planBatchRollback(
  books: BatchReversalBooks,
  batch: BatchRecord,
  input: { rollbackDate: string; reason: string },
): BatchRollbackPlan {
  if (batch.rolledBackAt !== null) {
    fail('CONFLICT', `batch "${batch.batchId}" was already rolled back at ${batch.rolledBackAt}`);
  }
  const rollbackDate = isoDate(input.rollbackDate);
  if (input.reason.trim() === '') fail('INVALID_INPUT', 'rollback reason must be non-empty');
  const drafts = batch.entryNumbers.map((entryNo) =>
    books.draftReversal(entryNo, {
      date: rollbackDate,
      memo: `Rollback batch ${batch.batchId}: ${input.reason}`,
    }),
  );
  return {
    batchId: batch.batchId,
    rollbackDate,
    entryNumbers: batch.entryNumbers,
    drafts,
  };
}

/** Return a new BatchRecord marked rolled back (immutable transition). */
export function markBatchRolledBack(batch: BatchRecord, at: string): BatchRecord {
  if (batch.rolledBackAt !== null) {
    fail('CONFLICT', `batch "${batch.batchId}" is already marked rolled back`);
  }
  return { ...batch, version: batch.version + 1, rolledBackAt: at };
}
