/**
 * Atomic persistence, text sanitization, and fail-closed ACL helpers for Busy-Season Deadlines.
 */
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import {
  appendClientAccessAudit,
  canSeatViewClient,
  loadClientAclState,
} from '../acl/index.ts';
import { fail } from '../core/errors.ts';
import { neutralizeFormulaCell } from '../export/sanitize.ts';
import type { FirmSeat } from '../firm-server/types.ts';
import { readBoundedUtf8, writeJsonAtomic } from '../modules/fs-atomic.ts';
import { assertSafeJsonObject, assertVisibleText } from '../signing/helpers.ts';
import {
  PRACTICE_DEADLINES_SCHEMA,
  type ClientReturnDeadline,
  type PracticeDeadlinesState,
} from './types.ts';

const DEADLINES_FILE = 'practice-deadlines.json';
const MAX_DEADLINES_BYTES = 8 * 1024 * 1024;

function deadlinesPath(dataDir: string): string {
  return join(dataDir, DEADLINES_FILE);
}

/** Validates visible text, enforces length bound, and neutralizes spreadsheet formulas. */
export function cleanPracticeText(value: string, label: string, maxLen: number): string {
  const visible = assertVisibleText(value.trim(), label);
  if (visible.length > maxLen) {
    fail('INVALID_INPUT', `${label} exceeds maximum length of ${String(maxLen)} characters`);
  }
  return visible.length === 0 ? '' : neutralizeFormulaCell(visible);
}

/** Validates a required non-empty visible text field. */
export function assertPracticeText(value: string, label: string, maxLen: number): string {
  const cleaned = cleanPracticeText(value, label, maxLen);
  if (cleaned.length === 0) fail('INVALID_INPUT', `${label} is required`);
  return cleaned;
}

/** Fail-closed client ACL check with workstation-attributed audit logging on denial. */
export function assertPracticeClientAccess(
  dataDir: string,
  seat: FirmSeat,
  clientId: string,
  meta: { readonly workstation: string; readonly nowIso: string },
): void {
  const aclState = loadClientAclState(dataDir);
  const decision = canSeatViewClient(aclState, seat, clientId, meta.nowIso);
  if (decision.allowed) return;
  appendClientAccessAudit(dataDir, {
    seatId: seat.seatId,
    clientId,
    action: 'denied',
    detail: `Practice action denied: ${decision.reason}`,
    workstation: meta.workstation,
    timestamp: meta.nowIso,
  });
  fail('NOT_ALLOWED', `Access denied for client ${clientId}: ${decision.reason}`);
}

/** Loads persisted busy-season deadlines state (or an empty state if absent). */
export function loadPracticeDeadlines(dataDir: string): PracticeDeadlinesState {
  const filePath = deadlinesPath(dataDir);
  if (!existsSync(filePath)) {
    return { schemaVersion: PRACTICE_DEADLINES_SCHEMA, items: [] };
  }
  const raw = readBoundedUtf8(filePath, MAX_DEADLINES_BYTES);
  const parsed: unknown = JSON.parse(raw);
  assertSafeJsonObject(parsed);
  if (typeof parsed !== 'object' || parsed === null || !Array.isArray((parsed as PracticeDeadlinesState).items)) {
    fail('INVALID_INPUT', 'Corrupt practice-deadlines.json state');
  }
  return parsed as PracticeDeadlinesState;
}

/** Atomically persists busy-season deadlines state to disk. */
export function saveDeadlinesState(dataDir: string, items: readonly ClientReturnDeadline[]): void {
  writeJsonAtomic(deadlinesPath(dataDir), {
    schemaVersion: PRACTICE_DEADLINES_SCHEMA,
    items,
  } satisfies PracticeDeadlinesState);
}

/** Finds a deadline record by ID or throws NOT_FOUND. */
export function findDeadlineOrFail(state: PracticeDeadlinesState, deadlineId: string): ClientReturnDeadline {
  const found = state.items.find((d) => d.deadlineId === deadlineId);
  if (!found) fail('NOT_FOUND', `Deadline not found: ${deadlineId}`);
  return found;
}
