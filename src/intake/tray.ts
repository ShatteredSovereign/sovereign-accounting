/**
 * ACL-Gated Global Intake Tray & Drag-and-Drop Chat Filing (FM-006, FM-012, FM-013, FM-016, FM-019, FM-020, FM-029).
 * Fail-closed client-level ACL enforcement, deterministic zero-LLM invisible-Unicode & prompt-injection
 * sanitization, CSV/formula neutralization, atomic persistence, and hash-chained workstation audit logging.
 */
import { existsSync } from 'node:fs';
import { hostname } from 'node:os';
import { join } from 'node:path';
import {
  appendClientAccessAudit,
  canSeatViewClient,
  filterClientsForSeat,
  loadClientAclState,
  type ClientAccessAuditEntry,
} from '../acl/index.ts';
import { fail } from '../core/errors.ts';
import { sha256, toHex } from '../core/hash.ts';
import { neutralizeFormulaCell } from '../export/sanitize.ts';
import type { FirmSeat } from '../firm-server/types.ts';
import { readBoundedUtf8, writeJsonAtomic } from '../modules/fs-atomic.ts';
import { scanUntrustedText, type SanitizeFindingKind } from '../security/sanitizer.ts';

/** Schema version for persisted intake tray records. */
export const INTAKE_TRAY_SCHEMA_VERSION = 'sovereign.intake-tray.v1' as const;

/** Maximum allowed text payload per filed intake item (512 KiB). */
export const MAX_INTAKE_TEXT_BYTES = 512 * 1024;
const MAX_FILENAME_CHARS = 180;
const MAX_NOTE_CHARS = 1000;
const MAX_TRAY_ITEMS = 500;
const MAX_TRAY_FILE_BYTES = 8 * 1024 * 1024;
const TRAY_FILE = 'intake-tray.json';

/** Source channel where an intake document was dropped or filed. */
export type IntakeFilingSource = 'chat_drop' | 'tray_drop' | 'manual' | 'client_drop';

const VALID_SOURCES: ReadonlySet<string> = new Set<IntakeFilingSource>([
  'chat_drop',
  'tray_drop',
  'manual',
  'client_drop',
]);

/** Compact sanitizer finding summary stored on an intake tray item. */
export interface IntakeSanitizeFindingSummary {
  readonly kind: SanitizeFindingKind;
  readonly severity: 'high' | 'medium';
  readonly rule: string;
}

/** One sanitized, ACL-gated document filed into the Global Intake Tray. */
export interface IntakeTrayItem {
  readonly itemId: string;
  readonly clientId: string;
  readonly safeFilename: string;
  readonly mimeType: string;
  readonly sizeBytes: number;
  readonly contentSha256: string;
  readonly sanitizedNote: string;
  readonly source: IntakeFilingSource;
  readonly filedBySeatId: string;
  readonly workstation: string;
  readonly filedAt: string;
  readonly flagged: boolean;
  readonly findingCount: number;
  readonly invisibleCount: number;
  readonly findings: readonly IntakeSanitizeFindingSummary[];
}

/** Persisted intake tray state on disk. */
export interface IntakeTrayState {
  readonly schemaVersion: typeof INTAKE_TRAY_SCHEMA_VERSION;
  readonly items: readonly IntakeTrayItem[];
}

/** Input to file a document into the Global Intake Tray. */
export interface FileIntakeDocumentInput {
  readonly dataDir: string;
  readonly seat: FirmSeat;
  readonly targetClientId: string;
  readonly filename: string;
  readonly mimeType?: string;
  readonly contentText?: string;
  readonly note?: string;
  readonly source?: IntakeFilingSource;
  readonly workstation?: string;
  readonly nowIso?: string;
}

/** Result returned after filing a document into the Global Intake Tray. */
export interface FileIntakeDocumentResult {
  readonly item: IntakeTrayItem;
  readonly auditEntry: ClientAccessAuditEntry;
}

/** Minimal client descriptor for ACL-filtered intake routing selectors. */
export interface IntakeClientDescriptor {
  readonly clientId: string;
  readonly name: string;
}

/** Returns true when value is a valid IntakeFilingSource. */
export function isIntakeFilingSource(value: unknown): value is IntakeFilingSource {
  return typeof value === 'string' && VALID_SOURCES.has(value);
}

function trayFilePath(dataDir: string): string {
  return join(dataDir, TRAY_FILE);
}

/** Loads the persisted Global Intake Tray state (returns empty state if absent). */
export function loadIntakeTrayState(dataDir: string): IntakeTrayState {
  const path = trayFilePath(dataDir);
  if (!existsSync(path)) {
    return { schemaVersion: INTAKE_TRAY_SCHEMA_VERSION, items: [] };
  }
  const raw = readBoundedUtf8(path, MAX_TRAY_FILE_BYTES);
  const parsed: unknown = JSON.parse(raw);
  if (typeof parsed !== 'object' || parsed === null) {
    fail('INVALID_INPUT', 'Corrupt intake tray state file');
  }
  const obj = parsed as { items?: unknown };
  const items = Array.isArray(obj.items) ? (obj.items as IntakeTrayItem[]) : [];
  return { schemaVersion: INTAKE_TRAY_SCHEMA_VERSION, items };
}

function stripPathAndDots(raw: string): string {
  const normalized = raw.replaceAll('\\', '/');
  const base = normalized.split('/').pop() ?? '';
  let out = base.trim();
  while (out.startsWith('.')) out = out.slice(1);
  return out.slice(0, MAX_FILENAME_CHARS);
}

function sanitizeIntakeFilename(rawFilename: string): {
  readonly safeFilename: string;
  readonly flagged: boolean;
  readonly invisibleCount: number;
  readonly findings: readonly IntakeSanitizeFindingSummary[];
} {
  const scan = scanUntrustedText(rawFilename);
  const base = stripPathAndDots(scan.cleanText);
  if (base.length === 0) {
    fail('INVALID_INPUT', 'filename must contain at least one visible non-path character');
  }
  const safeFilename = neutralizeFormulaCell(base);
  const findings = scan.findings.map((f) => ({ kind: f.kind, severity: f.severity, rule: f.rule }));
  return { safeFilename, flagged: scan.flagged, invisibleCount: scan.invisibleCount, findings };
}

function sanitizeIntakePayload(contentText: string, note: string): {
  readonly sizeBytes: number;
  readonly contentSha256: string;
  readonly sanitizedNote: string;
  readonly flagged: boolean;
  readonly invisibleCount: number;
  readonly findings: readonly IntakeSanitizeFindingSummary[];
} {
  const sizeBytes = Buffer.byteLength(contentText, 'utf8');
  if (!Number.isFinite(sizeBytes) || sizeBytes > MAX_INTAKE_TEXT_BYTES) {
    fail('INVALID_INPUT', `Intake document exceeds ${MAX_INTAKE_TEXT_BYTES} byte limit`);
  }
  const bodyScan = scanUntrustedText(contentText);
  const noteScan = scanUntrustedText(note.slice(0, MAX_NOTE_CHARS));
  const sanitizedNote = noteScan.cleanText.trim().length > 0 ? neutralizeFormulaCell(noteScan.cleanText.trim()) : '';
  const findings = [...bodyScan.findings, ...noteScan.findings].map((f) => ({
    kind: f.kind,
    severity: f.severity,
    rule: f.rule,
  }));
  return {
    sizeBytes,
    contentSha256: toHex(sha256(bodyScan.cleanText)),
    sanitizedNote,
    flagged: bodyScan.flagged || noteScan.flagged,
    invisibleCount: bodyScan.invisibleCount + noteScan.invisibleCount,
    findings,
  };
}

function buildItemId(clientId: string, contentSha256: string, filedAt: string): string {
  const digest = toHex(sha256(`${clientId}|${contentSha256}|${filedAt}`)).slice(0, 12);
  return `intake-${digest}`;
}

function sanitizeMimeType(raw: string | undefined): string {
  const trimmed = (raw ?? 'application/octet-stream').trim().toLowerCase();
  return trimmed.length > 0 && trimmed.length <= 100 ? trimmed : 'application/octet-stream';
}

/** Filters a list of clients to only those the active seat is permitted to access (fail-closed). */
export function listPermittedIntakeClients(
  dataDir: string,
  seat: FirmSeat,
  allClients: readonly IntakeClientDescriptor[],
  nowIso?: string,
): readonly IntakeClientDescriptor[] {
  const aclState = loadClientAclState(dataDir);
  if (nowIso === undefined) {
    return filterClientsForSeat(aclState, seat, allClients, (c) => c.clientId);
  }
  return allClients.filter((c) => canSeatViewClient(aclState, seat, c.clientId, nowIso).allowed);
}

/** Returns only intake tray items belonging to clients the active seat is permitted to view (fail-closed). */
export function listPermittedIntakeItems(
  dataDir: string,
  seat: FirmSeat,
  nowIso?: string,
): readonly IntakeTrayItem[] {
  const aclState = loadClientAclState(dataDir);
  const tray = loadIntakeTrayState(dataDir);
  return tray.items.filter((item) => canSeatViewClient(aclState, seat, item.clientId, nowIso).allowed);
}

/**
 * Files an untrusted document into a target client's intake tray:
 * 1. Enforces fail-closed client ACL (logs denied audit event on failure).
 * 2. Runs deterministic zero-LLM invisible-Unicode & prompt-injection sanitizer + FM-016 formula neutralization.
 * 3. Persists atomically and appends a hash-chained audit entry with OS workstation attribution.
 */
interface IntakeFilingMeta {
  readonly clientId: string;
  readonly source: IntakeFilingSource;
  readonly workstation: string;
  readonly nowIso: string;
}

function assertIntakeAclAllowed(input: FileIntakeDocumentInput, meta: IntakeFilingMeta): void {
  const aclState = loadClientAclState(input.dataDir);
  const decision = canSeatViewClient(aclState, input.seat, meta.clientId, meta.nowIso);
  if (decision.allowed) return;
  appendClientAccessAudit(input.dataDir, {
    seatId: input.seat.seatId,
    clientId: meta.clientId,
    action: 'denied',
    detail: `Intake filing denied (${meta.source}): ${decision.reason}`,
    workstation: meta.workstation,
    timestamp: meta.nowIso,
  });
  fail('NOT_ALLOWED', `Access denied for client "${meta.clientId}": ${decision.reason}`);
}

function buildSanitizedIntakeItem(
  input: FileIntakeDocumentInput,
  meta: IntakeFilingMeta,
): IntakeTrayItem {
  const nameClean = sanitizeIntakeFilename(input.filename);
  const bodyClean = sanitizeIntakePayload(input.contentText ?? '', input.note ?? '');
  const findings = [...nameClean.findings, ...bodyClean.findings];
  return {
    itemId: buildItemId(meta.clientId, bodyClean.contentSha256, meta.nowIso),
    clientId: meta.clientId,
    safeFilename: nameClean.safeFilename,
    mimeType: sanitizeMimeType(input.mimeType),
    sizeBytes: bodyClean.sizeBytes,
    contentSha256: bodyClean.contentSha256,
    sanitizedNote: bodyClean.sanitizedNote,
    source: meta.source,
    filedBySeatId: input.seat.seatId,
    workstation: meta.workstation,
    filedAt: meta.nowIso,
    flagged: nameClean.flagged || bodyClean.flagged,
    findingCount: findings.length,
    invisibleCount: nameClean.invisibleCount + bodyClean.invisibleCount,
    findings,
  };
}

function persistAndAuditIntakeItem(dataDir: string, item: IntakeTrayItem): ClientAccessAuditEntry {
  const state = loadIntakeTrayState(dataDir);
  const nextItems = [item, ...state.items].slice(0, MAX_TRAY_ITEMS);
  writeJsonAtomic(trayFilePath(dataDir), {
    schemaVersion: INTAKE_TRAY_SCHEMA_VERSION,
    items: nextItems,
  } satisfies IntakeTrayState);
  const statusTag = item.flagged ? `sanitized: ${String(item.findingCount)} finding(s)` : 'clean';
  const detail = `Filed ${item.safeFilename} via ${item.source} (${statusTag}, sha256=${item.contentSha256.slice(0, 12)})`;
  return appendClientAccessAudit(dataDir, {
    seatId: item.filedBySeatId,
    clientId: item.clientId,
    action: 'edit',
    detail,
    workstation: item.workstation,
    timestamp: item.filedAt,
  });
}

/** Files an untrusted document into a permitted client's intake tray with sanitization and audit logging. */
export function fileIntakeDocument(input: FileIntakeDocumentInput): FileIntakeDocumentResult {
  const targetClientId = input.targetClientId.trim();
  if (!targetClientId) fail('INVALID_INPUT', 'targetClientId is required');
  const meta: IntakeFilingMeta = {
    clientId: targetClientId,
    source: input.source ?? 'tray_drop',
    workstation: input.workstation?.trim() || hostname(),
    nowIso: input.nowIso ?? new Date().toISOString(),
  };
  assertIntakeAclAllowed(input, meta);
  const item = buildSanitizedIntakeItem(input, meta);
  const auditEntry = persistAndAuditIntakeItem(input.dataDir, item);
  return { item, auditEntry };
}
