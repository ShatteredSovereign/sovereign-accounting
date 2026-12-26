/**
 * Append-only SHA-256 hash-chained audit log for Firm Server actions.
 */
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { ensureSafeDir, readBoundedUtf8 } from '../modules/fs-atomic.ts';
import type { FirmAuditEntry } from './types.ts';

const GENESIS_HASH = '0'.repeat(64);
const MAX_AUDIT_LOG_BYTES = 64 * 1_048_576;

function auditLogPath(dataDir: string): string {
  const sovereignDir = ensureSafeDir(join(ensureSafeDir(dataDir), '.sovereign'));
  return join(sovereignDir, 'firm-audit.jsonl');
}

function computeEntryHash(entry: Omit<FirmAuditEntry, 'hash'>): string {
  const detailKeys = Object.keys(entry.details).sort();
  const detailPart = detailKeys.map((k) => `${k}=${entry.details[k] ?? ''}`).join('&');
  const payload = [
    String(entry.seq),
    entry.timestamp,
    entry.actorSeatId,
    entry.actorUsername,
    entry.action,
    entry.targetType,
    entry.targetId,
    detailPart,
    entry.prevHash,
  ].join('|');
  return createHash('sha256').update(payload, 'utf8').digest('hex');
}

/** Reads all audit log entries from the append-only JSONL file. */
export function readFirmAuditEntries(dataDir: string): readonly FirmAuditEntry[] {
  const filePath = auditLogPath(dataDir);
  if (!existsSync(filePath)) return [];
  const lines = readBoundedUtf8(filePath, MAX_AUDIT_LOG_BYTES).split('\n').filter((l) => l.trim().length > 0);
  return lines.map((line) => JSON.parse(line) as FirmAuditEntry);
}

/** Input fields to append a new entry to the Firm Server audit log. */
export interface AppendAuditInput {
  readonly actorSeatId: string;
  readonly actorUsername: string;
  readonly action: string;
  readonly targetType: string;
  readonly targetId: string;
  readonly details?: Readonly<Record<string, string>>;
}

/** Appends a tamper-evident hash-chained audit entry to firm-audit.jsonl. */
export function appendFirmAudit(dataDir: string, input: AppendAuditInput): FirmAuditEntry {
  const existing = readFirmAuditEntries(dataDir);
  const last = existing.length > 0 ? existing[existing.length - 1] : undefined;
  const prevHash = last === undefined ? GENESIS_HASH : last.hash;
  const base: Omit<FirmAuditEntry, 'hash'> = {
    seq: existing.length + 1,
    timestamp: new Date().toISOString(),
    actorSeatId: input.actorSeatId,
    actorUsername: input.actorUsername,
    action: input.action,
    targetType: input.targetType,
    targetId: input.targetId,
    details: input.details ?? {},
    prevHash,
  };
  const entry: FirmAuditEntry = { ...base, hash: computeEntryHash(base) };
  appendFileSync(auditLogPath(dataDir), `${JSON.stringify(entry)}\n`, { encoding: 'utf8', mode: 0o600 });
  return entry;
}

/** Verifies the complete SHA-256 hash chain of the Firm Server audit log. */
export function verifyFirmAuditChain(dataDir: string): { readonly ok: boolean; readonly count: number; readonly error?: string } {
  const entries = readFirmAuditEntries(dataDir);
  let expectedPrev = GENESIS_HASH;
  for (let idx = 0; idx < entries.length; idx += 1) {
    const e = entries[idx] as FirmAuditEntry;
    if (e.seq !== idx + 1) return { ok: false, count: entries.length, error: `Sequence mismatch at index ${idx}` };
    if (e.prevHash !== expectedPrev) return { ok: false, count: entries.length, error: `Broken prevHash at seq ${e.seq}` };
    const recomputed = computeEntryHash({
      seq: e.seq,
      timestamp: e.timestamp,
      actorSeatId: e.actorSeatId,
      actorUsername: e.actorUsername,
      action: e.action,
      targetType: e.targetType,
      targetId: e.targetId,
      details: e.details,
      prevHash: e.prevHash,
    });
    if (recomputed !== e.hash) return { ok: false, count: entries.length, error: `Hash mismatch at seq ${e.seq}` };
    expectedPrev = e.hash;
  }
  return { ok: true, count: entries.length };
}
