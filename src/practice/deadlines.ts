/**
 * Busy-Season Deadline & Extension Tracker + Missing Documents Queue
 * (FM-006, FM-012, FM-014, FM-016, FM-026, FM-029).
 * Strictly fail-closed under Client ACLs and logged to the hash-chained workstation audit trail.
 */
import { randomUUID } from 'node:crypto';
import { hostname } from 'node:os';
import {
  appendClientAccessAudit,
  canSeatViewClient,
  loadClientAclState,
} from '../acl/index.ts';
import { fail } from '../core/errors.ts';
import type { FirmSeat } from '../firm-server/types.ts';
import {
  assertPracticeClientAccess,
  assertPracticeText,
  cleanPracticeText,
  findDeadlineOrFail,
  loadPracticeDeadlines,
  saveDeadlinesState,
} from './deadlines-store.ts';
import type {
  AddMissingDocumentInput,
  DeadlineMutationResult,
  MarkMissingDocumentInput,
  UpdateDeadlineStatusInput,
  UpsertClientDeadlineInput,
} from './inputs.ts';
import {
  assertIsoDate,
  assertValidTaxYear,
  computeStatutoryDates,
  isEntityReturnType,
  isReturnWorkflowStatus,
  normalizeStateCode,
} from './statutory.ts';
import type {
  ClientReturnDeadline,
  EntityReturnType,
  MissingDocumentItem,
  ReturnWorkflowStatus,
} from './types.ts';

export { loadPracticeDeadlines };

const MAX_LABEL_CHARS = 240;
const MAX_NOTES_CHARS = 1000;

const INITIAL_WORKFLOW: Pick<
  ClientReturnDeadline,
  'status' | 'extensionFiledDate' | 'extensionConfirmationRef' | 'filedDate' | 'missingDocs'
> = {
  status: 'not-started',
  extensionFiledDate: null,
  extensionConfirmationRef: null,
  filedDate: null,
  missingDocs: [],
};

function matchesDeadlineFilter(
  item: ClientReturnDeadline,
  filter: { readonly taxYear?: number; readonly status?: ReturnWorkflowStatus } | undefined,
): boolean {
  if (!filter) return true;
  if (filter.taxYear !== undefined && item.taxYear !== filter.taxYear) return false;
  return filter.status === undefined || item.status === filter.status;
}

/** Lists busy-season deadline records strictly filtered by the seat's active client ACLs. */
export function listPermittedDeadlines(
  dataDir: string,
  seat: FirmSeat,
  filter?: { readonly taxYear?: number; readonly status?: ReturnWorkflowStatus; readonly nowIso?: string },
): readonly ClientReturnDeadline[] {
  const nowIso = filter?.nowIso ?? new Date().toISOString();
  const aclState = loadClientAclState(dataDir);
  return loadPracticeDeadlines(dataDir).items.filter(
    (item) => canSeatViewClient(aclState, seat, item.clientId, nowIso).allowed && matchesDeadlineFilter(item, filter),
  );
}

function buildDeadlineId(clientId: string, taxYear: number, entityType: EntityReturnType): string {
  return `dl_${clientId}_${String(taxYear)}_${entityType}`;
}

function buildDeadlineRecord(
  input: UpsertClientDeadlineInput,
  existing: ClientReturnDeadline | undefined,
  meta: { readonly clientId: string; readonly taxYear: number; readonly deadlineId: string; readonly nowIso: string; readonly workstation: string },
): ClientReturnDeadline {
  const statutory = computeStatutoryDates(meta.taxYear, input.entityType);
  const prev = existing ?? INITIAL_WORKFLOW;
  const fallbackName = existing ? existing.clientName : meta.clientId;
  const clientName = cleanPracticeText(input.clientName ?? fallbackName, 'clientName', MAX_LABEL_CHARS) || meta.clientId;
  const stateDueDate = input.stateDueDate ? assertIsoDate(input.stateDueDate, 'stateDueDate') : null;
  return {
    deadlineId: meta.deadlineId,
    clientId: meta.clientId,
    clientName,
    taxYear: meta.taxYear,
    entityType: input.entityType,
    extensionForm: statutory.extensionForm,
    federalDueDate: statutory.federalDueDate,
    extendedDueDate: statutory.extendedDueDate,
    stateCode: normalizeStateCode(input.stateCode),
    stateDueDate,
    status: prev.status,
    extensionFiledDate: prev.extensionFiledDate,
    extensionConfirmationRef: prev.extensionConfirmationRef,
    filedDate: prev.filedDate,
    missingDocs: prev.missingDocs,
    updatedAt: meta.nowIso,
    updatedBySeatId: input.seat.seatId,
    workstation: meta.workstation,
  };
}

/** Creates or updates a client's statutory tax deadline record with ACL & audit enforcement. */
export function upsertClientDeadline(input: UpsertClientDeadlineInput): DeadlineMutationResult {
  const clientId = assertPracticeText(input.clientId, 'clientId', 120);
  if (!isEntityReturnType(input.entityType)) fail('INVALID_INPUT', 'Unsupported entityType');
  const taxYear = assertValidTaxYear(input.taxYear);
  const nowIso = input.nowIso ?? new Date().toISOString();
  const workstation = input.workstation?.trim() || hostname();
  assertPracticeClientAccess(input.dataDir, input.seat, clientId, { workstation, nowIso });

  const state = loadPracticeDeadlines(input.dataDir);
  const deadlineId = buildDeadlineId(clientId, taxYear, input.entityType);
  const existing = state.items.find((d) => d.deadlineId === deadlineId);
  const nextRecord = buildDeadlineRecord(input, existing, { clientId, taxYear, deadlineId, nowIso, workstation });
  saveDeadlinesState(input.dataDir, [nextRecord, ...state.items.filter((d) => d.deadlineId !== deadlineId)]);
  const auditEntry = appendClientAccessAudit(input.dataDir, {
    seatId: input.seat.seatId,
    clientId,
    action: 'edit',
    detail: `Upserted deadline ${deadlineId} (due ${nextRecord.federalDueDate}, ext ${nextRecord.extensionForm})`,
    workstation,
    timestamp: nowIso,
  });
  return { deadline: nextRecord, auditEntry };
}

function resolveOptionalDate(val: string | null | undefined, fallback: string | null, label: string): string | null {
  if (val === undefined) return fallback;
  if (val === null || val.trim() === '') return null;
  return assertIsoDate(val, label);
}

function resolveExtensionMeta(
  input: UpdateDeadlineStatusInput,
  existing: ClientReturnDeadline,
): { readonly extDate: string | null; readonly extRef: string | null; readonly filedDate: string | null } {
  const extDate = resolveOptionalDate(input.extensionFiledDate, existing.extensionFiledDate, 'extensionFiledDate');
  const rawRef = input.extensionConfirmationRef;
  const extRef = rawRef === undefined
    ? existing.extensionConfirmationRef
    : (cleanPracticeText(rawRef ?? '', 'extensionConfirmationRef', MAX_LABEL_CHARS) || null);
  const filedDate = resolveOptionalDate(input.filedDate, existing.filedDate, 'filedDate');
  if (input.status === 'extended' && (extDate === null || extRef === null)) {
    fail('INVALID_INPUT', 'Extension filed date and confirmation reference are required when marking extended');
  }
  return { extDate, extRef, filedDate };
}

/** Updates a deadline's workflow status and extension/filing metadata with ACL & audit enforcement. */
export function updateDeadlineStatus(input: UpdateDeadlineStatusInput): DeadlineMutationResult {
  if (!isReturnWorkflowStatus(input.status)) fail('INVALID_INPUT', 'Invalid return workflow status');
  const nowIso = input.nowIso ?? new Date().toISOString();
  const workstation = input.workstation?.trim() || hostname();
  const state = loadPracticeDeadlines(input.dataDir);
  const existing = findDeadlineOrFail(state, input.deadlineId);
  assertPracticeClientAccess(input.dataDir, input.seat, existing.clientId, { workstation, nowIso });

  const meta = resolveExtensionMeta(input, existing);
  const updated: ClientReturnDeadline = {
    ...existing,
    status: input.status,
    extensionFiledDate: meta.extDate,
    extensionConfirmationRef: meta.extRef,
    filedDate: meta.filedDate,
    updatedAt: nowIso,
    updatedBySeatId: input.seat.seatId,
    workstation,
  };
  saveDeadlinesState(input.dataDir, state.items.map((d) => (d.deadlineId === existing.deadlineId ? updated : d)));
  const auditEntry = appendClientAccessAudit(input.dataDir, {
    seatId: input.seat.seatId,
    clientId: existing.clientId,
    action: 'edit',
    detail: `Updated deadline ${existing.deadlineId} status -> ${input.status}`,
    workstation,
    timestamp: nowIso,
  });
  return { deadline: updated, auditEntry };
}

/** Appends a requested document to a client's Missing Documents Queue. */
export function addMissingDocument(input: AddMissingDocumentInput): DeadlineMutationResult {
  const nowIso = input.nowIso ?? new Date().toISOString();
  const workstation = input.workstation?.trim() || hostname();
  const state = loadPracticeDeadlines(input.dataDir);
  const existing = findDeadlineOrFail(state, input.deadlineId);
  assertPracticeClientAccess(input.dataDir, input.seat, existing.clientId, { workstation, nowIso });

  const doc: MissingDocumentItem = {
    docId: `mdoc_${randomUUID().replaceAll('-', '').slice(0, 12)}`,
    item: assertPracticeText(input.item, 'item', MAX_LABEL_CHARS),
    requestedDate: input.requestedDate ? assertIsoDate(input.requestedDate, 'requestedDate') : nowIso.slice(0, 10),
    received: false,
    receivedDate: null,
    notes: cleanPracticeText(input.notes ?? '', 'notes', MAX_NOTES_CHARS),
  };
  const updated: ClientReturnDeadline = {
    ...existing,
    missingDocs: [...existing.missingDocs, doc],
    updatedAt: nowIso,
    updatedBySeatId: input.seat.seatId,
    workstation,
  };
  saveDeadlinesState(input.dataDir, state.items.map((d) => (d.deadlineId === existing.deadlineId ? updated : d)));
  const auditEntry = appendClientAccessAudit(input.dataDir, {
    seatId: input.seat.seatId,
    clientId: existing.clientId,
    action: 'edit',
    detail: `Requested missing doc "${doc.item}" on ${existing.deadlineId}`,
    workstation,
    timestamp: nowIso,
  });
  return { deadline: updated, auditEntry };
}

function resolveReceivedDate(input: MarkMissingDocumentInput, nowIso: string): string | null {
  if (!input.received) return null;
  return input.receivedDate ? assertIsoDate(input.receivedDate, 'receivedDate') : nowIso.slice(0, 10);
}

function updateMissingDocItem(
  item: MissingDocumentItem,
  input: MarkMissingDocumentInput,
  recDate: string | null,
): MissingDocumentItem {
  if (item.docId !== input.docId) return item;
  const notes = input.notes === undefined ? item.notes : cleanPracticeText(input.notes, 'notes', MAX_NOTES_CHARS);
  return { ...item, received: input.received, receivedDate: recDate, notes };
}

/** Marks a Missing Documents Queue item received (or back to pending). */
export function markMissingDocumentReceived(input: MarkMissingDocumentInput): DeadlineMutationResult {
  const nowIso = input.nowIso ?? new Date().toISOString();
  const workstation = input.workstation?.trim() || hostname();
  const state = loadPracticeDeadlines(input.dataDir);
  const existing = findDeadlineOrFail(state, input.deadlineId);
  assertPracticeClientAccess(input.dataDir, input.seat, existing.clientId, { workstation, nowIso });

  if (!existing.missingDocs.some((m) => m.docId === input.docId)) {
    fail('NOT_FOUND', `Missing document item not found: ${input.docId}`);
  }
  const recDate = resolveReceivedDate(input, nowIso);
  const updated: ClientReturnDeadline = {
    ...existing,
    missingDocs: existing.missingDocs.map((m) => updateMissingDocItem(m, input, recDate)),
    updatedAt: nowIso,
    updatedBySeatId: input.seat.seatId,
    workstation,
  };
  saveDeadlinesState(input.dataDir, state.items.map((d) => (d.deadlineId === existing.deadlineId ? updated : d)));
  const auditEntry = appendClientAccessAudit(input.dataDir, {
    seatId: input.seat.seatId,
    clientId: existing.clientId,
    action: 'edit',
    detail: `Marked missing doc ${input.docId} received=${String(input.received)} on ${existing.deadlineId}`,
    workstation,
    timestamp: nowIso,
  });
  return { deadline: updated, auditEntry };
}
