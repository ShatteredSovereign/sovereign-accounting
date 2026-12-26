/**
 * Hash-chained client-access audit log (with workstation hostname attribution)
 * and deterministic snooping alert detector (FM-006, FM-029).
 */
import { appendFileSync, existsSync } from 'node:fs';
import { hostname } from 'node:os';
import { join } from 'node:path';
import { fail } from '../core/errors.ts';
import { sha256, toHex } from '../core/hash.ts';
import { ensureSafeDir, readBoundedUtf8 } from '../modules/fs-atomic.ts';
import { findClientPolicy } from './policy.ts';
import {
  ACL_AUDIT_GENESIS,
  type ClientAccessAction,
  type ClientAccessAuditEntry,
  type ClientAclState,
  type SnoopingAlert,
} from './types.ts';

const AUDIT_FILE = 'client-access-audit.jsonl';
const MAX_AUDIT_BYTES = 10 * 1024 * 1024;
const DEFAULT_DENIED_THRESHOLD = 3;
const DEFAULT_DENIED_WINDOW_MS = 15 * 60 * 1000;
const DEFAULT_BURST_THRESHOLD = 5;
const DEFAULT_BURST_WINDOW_MS = 10 * 60 * 1000;

/** Input for appending a client-access audit event. */
export interface AppendClientAuditInput {
  readonly seatId: string;
  readonly clientId: string;
  readonly action: ClientAccessAction;
  readonly detail: string;
  readonly workstation?: string;
  readonly timestamp?: string;
}

/** Configurable thresholds for deterministic snooping detection. */
export interface SnoopingDetectorOptions {
  readonly deniedThreshold?: number;
  readonly deniedWindowMs?: number;
  readonly burstDistinctClients?: number;
  readonly burstWindowMs?: number;
  readonly partnerSeatIds?: ReadonlySet<string>;
}

/** Audit chain verification result. */
export interface ClientAuditChainResult {
  readonly valid: boolean;
  readonly count: number;
  readonly headHash: string;
  readonly error?: string;
}

function auditFilePath(dataDir: string): string {
  return join(dataDir, AUDIT_FILE);
}

function computeAuditHash(entry: Omit<ClientAccessAuditEntry, 'hash'>): string {
  const payload = JSON.stringify([
    entry.seq,
    entry.timestamp,
    entry.seatId,
    entry.workstation,
    entry.clientId,
    entry.action,
    entry.detail,
    entry.prevHash,
  ]);
  return toHex(sha256(payload));
}

/** Reads all client-access audit entries from the JSONL log. */
export function readClientAccessAudit(dataDir: string): readonly ClientAccessAuditEntry[] {
  const filePath = auditFilePath(dataDir);
  if (!existsSync(filePath)) return [];
  const raw = readBoundedUtf8(filePath, MAX_AUDIT_BYTES).trim();
  if (raw.length === 0) return [];
  return raw.split('\n').map((line) => JSON.parse(line) as ClientAccessAuditEntry);
}

/** Appends one hash-chained client-access audit entry with workstation attribution. */
export function appendClientAccessAudit(
  dataDir: string,
  input: AppendClientAuditInput,
): ClientAccessAuditEntry {
  ensureSafeDir(dataDir);
  const existing = readClientAccessAudit(dataDir);
  const last = existing[existing.length - 1];
  const seq = last ? last.seq + 1 : 1;
  const prevHash = last ? last.hash : ACL_AUDIT_GENESIS;
  const workstation = (input.workstation?.trim() ?? '') || hostname();
  const timestamp = input.timestamp ?? new Date().toISOString();
  const unsigned: Omit<ClientAccessAuditEntry, 'hash'> = {
    seq,
    timestamp,
    seatId: input.seatId,
    workstation,
    clientId: input.clientId,
    action: input.action,
    detail: input.detail,
    prevHash,
  };
  const entry: ClientAccessAuditEntry = { ...unsigned, hash: computeAuditHash(unsigned) };
  appendFileSync(auditFilePath(dataDir), `${JSON.stringify(entry)}\n`, { encoding: 'utf8', mode: 0o600 });
  return entry;
}

function checkAuditEntry(e: ClientAccessAuditEntry, expectedSeq: number, expectedPrev: string): string | null {
  if (e.seq !== expectedSeq) return `Seq mismatch at index ${expectedSeq - 1}`;
  if (e.prevHash !== expectedPrev) return `Broken prevHash at seq ${e.seq}`;
  const { hash, ...rest } = e;
  return computeAuditHash(rest) === hash ? null : `Tampered hash at seq ${e.seq}`;
}

/** Verifies the integrity of the hash-chained client-access audit log. */
export function verifyClientAccessAuditChain(dataDir: string): ClientAuditChainResult {
  const entries = readClientAccessAudit(dataDir);
  let expectedPrev = ACL_AUDIT_GENESIS;
  for (let i = 0; i < entries.length; i += 1) {
    const e = entries[i];
    if (!e) continue;
    const err = checkAuditEntry(e, i + 1, expectedPrev);
    if (err !== null) return { valid: false, count: entries.length, headHash: expectedPrev, error: err };
    expectedPrev = e.hash;
  }
  return { valid: true, count: entries.length, headHash: expectedPrev };
}

function positiveFinite(val: number | undefined, fallback: number, name: string): number {
  if (val === undefined) return fallback;
  if (!Number.isFinite(val) || val <= 0) fail('INVALID_INPUT', `${name} must be a positive finite number`);
  return val;
}

function groupBySeat(
  entries: readonly ClientAccessAuditEntry[],
): ReadonlyMap<string, readonly ClientAccessAuditEntry[]> {
  const map = new Map<string, ClientAccessAuditEntry[]>();
  for (const e of entries) {
    const list = map.get(e.seatId) ?? [];
    list.push(e);
    map.set(e.seatId, list);
  }
  return map;
}

function detectDeniedAlerts(
  seatId: string,
  events: readonly ClientAccessAuditEntry[],
  threshold: number,
  windowMs: number,
): SnoopingAlert | null {
  const denied = events.filter((e) => e.action === 'denied');
  if (denied.length < threshold) return null;
  for (let i = 0; i <= denied.length - threshold; i += 1) {
    const start = denied[i];
    const end = denied[i + threshold - 1];
    if (!start || !end) continue;
    const span = Date.parse(end.timestamp) - Date.parse(start.timestamp);
    if (!Number.isFinite(span) || span > windowMs) continue;
    const clientIds = [...new Set(denied.slice(i).map((d) => d.clientId))];
    return {
      alertId: `snoop-denied-${seatId}-${start.seq}`,
      kind: 'repeated_denied_attempts',
      severity: 'high',
      seatId,
      workstation: end.workstation,
      clientIds,
      eventCount: denied.length - i,
      windowStart: start.timestamp,
      windowEnd: end.timestamp,
      message: `Seat ${seatId} (${end.workstation}) hit ${denied.length - i} denied client-access attempts`,
    };
  }
  return null;
}

function isUnassignedRestrictedHit(
  seatId: string,
  entry: ClientAccessAuditEntry,
  state: ClientAclState,
): boolean {
  if (entry.action !== 'denied') return false;
  const pol = findClientPolicy(state, entry.clientId);
  if (!pol || pol.tier === 'standard') return false;
  return pol.signingPartnerSeatId !== seatId && !pol.assignedSeatIds.includes(seatId);
}

function detectUnassignedAlerts(
  seatId: string,
  events: readonly ClientAccessAuditEntry[],
  state: ClientAclState,
): SnoopingAlert | null {
  const hits = events.filter((e) => isUnassignedRestrictedHit(seatId, e, state));
  const first = hits[0];
  const last = hits[hits.length - 1];
  if (!first || !last) return null;
  const clientIds = [...new Set(hits.map((h) => h.clientId))];
  return {
    alertId: `snoop-unassigned-${seatId}-${first.seq}`,
    kind: 'unassigned_client_access',
    severity: 'high',
    seatId,
    workstation: last.workstation,
    clientIds,
    eventCount: hits.length,
    windowStart: first.timestamp,
    windowEnd: last.timestamp,
    message: `Seat ${seatId} (${last.workstation}) attempted unassigned/restricted client access (${clientIds.join(', ')})`,
  };
}

function collectDistinctWindow(
  reads: readonly ClientAccessAuditEntry[],
  startIndex: number,
  startMs: number,
  windowMs: number,
): { readonly distinct: ReadonlySet<string>; readonly endEvent: ClientAccessAuditEntry } {
  const distinct = new Set<string>();
  let endEvent = reads[startIndex] as ClientAccessAuditEntry;
  for (let j = startIndex; j < reads.length; j += 1) {
    const cur = reads[j];
    if (!cur) break;
    const curMs = Date.parse(cur.timestamp);
    if (!Number.isFinite(curMs) || curMs - startMs > windowMs) break;
    distinct.add(cur.clientId);
    endEvent = cur;
  }
  return { distinct, endEvent };
}

function detectBurstAlert(
  seatId: string,
  events: readonly ClientAccessAuditEntry[],
  threshold: number,
  windowMs: number,
): SnoopingAlert | null {
  const reads = events.filter((e) => e.action === 'view' || e.action === 'export');
  for (let i = 0; i < reads.length; i += 1) {
    const start = reads[i];
    if (!start) continue;
    const startMs = Date.parse(start.timestamp);
    if (!Number.isFinite(startMs)) continue;
    const { distinct, endEvent } = collectDistinctWindow(reads, i, startMs, windowMs);
    if (distinct.size < threshold) continue;
    return {
      alertId: `snoop-burst-${seatId}-${start.seq}`,
      kind: 'unrelated_client_burst',
      severity: 'warn',
      seatId,
      workstation: endEvent.workstation,
      clientIds: [...distinct],
      eventCount: distinct.size,
      windowStart: start.timestamp,
      windowEnd: endEvent.timestamp,
      message: `Seat ${seatId} (${endEvent.workstation}) accessed ${distinct.size} distinct clients in rapid succession`,
    };
  }
  return null;
}

interface ResolvedSnoopingConfig {
  readonly deniedThreshold: number;
  readonly deniedWindowMs: number;
  readonly burstThreshold: number;
  readonly burstWindowMs: number;
  readonly partners: ReadonlySet<string>;
}

function collectSeatAlerts(
  seatId: string,
  events: readonly ClientAccessAuditEntry[],
  state: ClientAclState,
  cfg: ResolvedSnoopingConfig,
): SnoopingAlert[] {
  const found: SnoopingAlert[] = [];
  const denied = detectDeniedAlerts(seatId, events, cfg.deniedThreshold, cfg.deniedWindowMs);
  if (denied) found.push(denied);
  const unassigned = detectUnassignedAlerts(seatId, events, state);
  if (unassigned) found.push(unassigned);
  if (!cfg.partners.has(seatId)) {
    const burst = detectBurstAlert(seatId, events, cfg.burstThreshold, cfg.burstWindowMs);
    if (burst) found.push(burst);
  }
  return found;
}

/** Runs deterministic snooping detection over the client-access audit log. */
export function detectSnoopingAlerts(
  entries: readonly ClientAccessAuditEntry[],
  state: ClientAclState,
  options: SnoopingDetectorOptions = {},
): readonly SnoopingAlert[] {
  const cfg: ResolvedSnoopingConfig = {
    deniedThreshold: positiveFinite(options.deniedThreshold, DEFAULT_DENIED_THRESHOLD, 'deniedThreshold'),
    deniedWindowMs: positiveFinite(options.deniedWindowMs, DEFAULT_DENIED_WINDOW_MS, 'deniedWindowMs'),
    burstThreshold: positiveFinite(options.burstDistinctClients, DEFAULT_BURST_THRESHOLD, 'burstDistinctClients'),
    burstWindowMs: positiveFinite(options.burstWindowMs, DEFAULT_BURST_WINDOW_MS, 'burstWindowMs'),
    partners: options.partnerSeatIds ?? new Set<string>(),
  };
  const alerts: SnoopingAlert[] = [];
  for (const [seatId, events] of groupBySeat(entries)) {
    alerts.push(...collectSeatAlerts(seatId, events, state, cfg));
  }
  return alerts;
}
