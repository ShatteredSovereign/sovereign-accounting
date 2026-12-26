/**
 * Plain per-client workpaper storage with immutable SHA-256 revisions, soft-delete to
 * owner-only Trash, and single-file recovery (in-place or side-by-side).
 */
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, unlinkSync } from 'node:fs';
import { basename, extname, join, resolve } from 'node:path';
import { assertWithinDir, readRegularFileSync, writeAtomicFile } from '../backup/fs-safe.ts';
import { fail } from '../core/errors.ts';
import { sha256, toHex } from '../core/hash.ts';
import {
  assertValidWorkpaperSize,
  resolveSafeWorkpaperPath,
  validateClientUuid,
  validateWorkpaperRelPath,
} from './path-guard.ts';
import {
  WORKPAPER_INDEX_VERSION,
  type RestoreWorkpaperInput,
  type RestoreWorkpaperResult,
  type SoftDeleteWorkpaperInput,
  type TrashEntry,
  type WorkpaperIndex,
  type WorkpaperRecord,
  type WorkpaperRevision,
  type WriteWorkpaperInput,
} from './types.ts';

interface ClientDirs {
  readonly clientDir: string;
  readonly workpapersDir: string;
  readonly historyDir: string;
  readonly trashDir: string;
  readonly indexPath: string;
}

function clientDirs(dataDir: string, clientUuid: string): ClientDirs {
  const cleanId = validateClientUuid(clientUuid);
  const clientDir = join(resolve(dataDir), 'clients', cleanId);
  return {
    clientDir,
    workpapersDir: join(clientDir, 'workpapers'),
    historyDir: join(clientDir, 'history'),
    trashDir: join(clientDir, 'trash'),
    indexPath: join(clientDir, 'workpaper-index.json'),
  };
}

function ensureClientDirs(dirs: ClientDirs): void {
  mkdirSync(dirs.workpapersDir, { recursive: true });
  mkdirSync(dirs.historyDir, { recursive: true });
  mkdirSync(dirs.trashDir, { recursive: true });
}

function loadIndex(dirs: ClientDirs, clientUuid: string): WorkpaperIndex {
  if (!existsSync(dirs.indexPath)) {
    return { schemaVersion: WORKPAPER_INDEX_VERSION, clientUuid, updatedAt: '', files: Object.create(null) as Record<string, WorkpaperRecord> };
  }
  const safePath = assertWithinDir(dirs.clientDir, dirs.indexPath);
  const parsed = JSON.parse(readRegularFileSync(safePath).toString('utf8')) as WorkpaperIndex;
  const files = Object.create(null) as Record<string, WorkpaperRecord>;
  for (const [k, v] of Object.entries(parsed.files)) {
    files[k] = v;
  }
  return { ...parsed, files };
}

function saveIndex(dirs: ClientDirs, index: WorkpaperIndex): void {
  writeAtomicFile(dirs.indexPath, `${JSON.stringify(index, null, 2)}\n`);
}

function getRecord(index: WorkpaperIndex, relPath: string): WorkpaperRecord | undefined {
  return Object.hasOwn(index.files, relPath) ? index.files[relPath] : undefined;
}

function requireActor(actor: string): string {
  const trimmed = actor.trim();
  if (trimmed.length === 0) fail('INVALID_INPUT', 'actor must be a non-empty string');
  return trimmed;
}

function buildUpdatedRecord(
  existing: WorkpaperRecord | undefined,
  relPath: string,
  meta: { readonly digest: string; readonly bytes: number; readonly blobName: string; readonly actor: string; readonly now: string; readonly note?: string },
): WorkpaperRecord {
  const nextVersion = existing ? existing.currentVersion + 1 : 1;
  const rev: WorkpaperRevision = {
    version: nextVersion,
    sha256: meta.digest,
    bytes: meta.bytes,
    blobName: meta.blobName,
    actor: meta.actor,
    timestamp: meta.now,
    ...(meta.note ? { note: meta.note } : {}),
  };
  return {
    relativePath: relPath,
    currentVersion: nextVersion,
    currentSha256: meta.digest,
    bytes: meta.bytes,
    updatedAt: meta.now,
    updatedBy: meta.actor,
    deleted: false,
    deletedAt: null,
    deletedBy: null,
    trashFileName: null,
    revisions: existing ? [...existing.revisions, rev] : [rev],
  };
}

/** Writes or updates a workpaper, preserving every version as an immutable SHA-256 blob. */
export function writeWorkpaperFile(input: WriteWorkpaperInput): WorkpaperRecord {
  const actor = requireActor(input.actor);
  const cleanId = validateClientUuid(input.clientUuid);
  const cleanRel = validateWorkpaperRelPath(input.relativePath);
  const buf = Buffer.isBuffer(input.content) ? input.content : Buffer.from(input.content, 'utf8');
  assertValidWorkpaperSize(buf.length, input.maxBytes);

  const dirs = clientDirs(input.dataDir, cleanId);
  ensureClientDirs(dirs);
  const livePath = resolveSafeWorkpaperPath(dirs.workpapersDir, cleanRel);
  const digest = toHex(sha256(buf));
  const blobName = `${digest}.blob`;
  const blobPath = join(dirs.historyDir, blobName);
  if (!existsSync(blobPath)) writeAtomicFile(blobPath, buf);
  writeAtomicFile(livePath, buf);

  const now = input.now ?? new Date().toISOString();
  const index = loadIndex(dirs, cleanId);
  const updated = buildUpdatedRecord(getRecord(index, cleanRel), cleanRel, {
    digest,
    bytes: buf.length,
    blobName,
    actor,
    now,
    ...(input.note ? { note: input.note } : {}),
  });
  const files = Object.assign(Object.create(null) as Record<string, WorkpaperRecord>, index.files, { [cleanRel]: updated });
  saveIndex(dirs, { schemaVersion: WORKPAPER_INDEX_VERSION, clientUuid: cleanId, updatedAt: now, files });
  return updated;
}

/**
 * Staff Delete NEVER erases from disk: moves the live file into the owner-only Trash bin
 * tagged with who deleted it and when, while preserving all history/ blobs intact.
 */
export function softDeleteWorkpaperFile(input: SoftDeleteWorkpaperInput): WorkpaperRecord {
  const actor = requireActor(input.actor);
  const cleanId = validateClientUuid(input.clientUuid);
  const cleanRel = validateWorkpaperRelPath(input.relativePath);
  const dirs = clientDirs(input.dataDir, cleanId);
  ensureClientDirs(dirs);

  const index = loadIndex(dirs, cleanId);
  const existing = getRecord(index, cleanRel);
  if (!existing || existing.deleted) {
    fail('NOT_FOUND', `active workpaper not found: "${cleanRel}"`);
  }
  const livePath = resolveSafeWorkpaperPath(dirs.workpapersDir, cleanRel);
  if (!existsSync(livePath)) fail('NOT_FOUND', `live workpaper file missing: "${cleanRel}"`);

  const bytes = readRegularFileSync(livePath);
  const now = input.now ?? new Date().toISOString();
  const stamp = now.replace(/[^0-9A-Za-z]/g, '').slice(0, 15);
  const trashFileName = `${stamp}-${randomBytes(3).toString('hex')}-${basename(cleanRel)}`;
  writeAtomicFile(join(dirs.trashDir, trashFileName), bytes);
  unlinkSync(livePath);

  const updated: WorkpaperRecord = {
    ...existing,
    deleted: true,
    deletedAt: now,
    deletedBy: actor,
    trashFileName,
  };
  const files = Object.assign(Object.create(null) as Record<string, WorkpaperRecord>, index.files, { [cleanRel]: updated });
  saveIndex(dirs, { schemaVersion: WORKPAPER_INDEX_VERSION, clientUuid: cleanId, updatedAt: now, files });
  return updated;
}

/** Lists all tracked workpapers for a single client (active and soft-deleted). */
export function listWorkpapers(dataDir: string, clientUuid: string): readonly WorkpaperRecord[] {
  const cleanId = validateClientUuid(clientUuid);
  const dirs = clientDirs(dataDir, cleanId);
  const index = loadIndex(dirs, cleanId);
  return Object.values(index.files).sort((a, b) => a.relativePath.localeCompare(b.relativePath));
}

/** Returns the full revision history for one workpaper file. */
export function getWorkpaperHistory(dataDir: string, clientUuid: string, relativePath: string): WorkpaperRecord {
  const cleanId = validateClientUuid(clientUuid);
  const cleanRel = validateWorkpaperRelPath(relativePath);
  const dirs = clientDirs(dataDir, cleanId);
  const rec = getRecord(loadIndex(dirs, cleanId), cleanRel);
  if (!rec) fail('NOT_FOUND', `workpaper not found: "${cleanRel}"`);
  return rec;
}

/** Lists all soft-deleted workpapers waiting in the owner-only Trash bin for one client. */
export function listOwnerTrash(dataDir: string, clientUuid: string): readonly TrashEntry[] {
  const out: TrashEntry[] = [];
  for (const r of listWorkpapers(dataDir, clientUuid)) {
    if (!r.deleted || r.deletedAt === null || r.deletedBy === null || r.trashFileName === null) continue;
    out.push({
      relativePath: r.relativePath,
      trashFileName: r.trashFileName,
      deletedAt: r.deletedAt,
      deletedBy: r.deletedBy,
      latestVersion: r.currentVersion,
      sha256: r.currentSha256,
      bytes: r.bytes,
    });
  }
  return out;
}

function buildSideBySidePath(relPath: string, version: number): string {
  const ext = extname(relPath);
  const stem = ext.length > 0 ? relPath.slice(0, -ext.length) : relPath;
  return `${stem}.restored-v${version}${ext}`;
}

function pickRevision(record: WorkpaperRecord, version?: number): WorkpaperRevision {
  const targetVer = version ?? record.currentVersion;
  const rev = record.revisions.find((r) => r.version === targetVer);
  if (!rev) fail('NOT_FOUND', `revision v${String(targetVer)} not found for "${record.relativePath}"`);
  return rev;
}

/**
 * Owner-only one-click single-file restore (in-place or side-by-side copy).
 * Verifies the historical blob SHA-256 before restoring and never touches other clients.
 */
export function restoreWorkpaperFile(input: RestoreWorkpaperInput): RestoreWorkpaperResult {
  if (input.actorRole !== 'owner') {
    fail('NOT_ALLOWED', `only an owner can restore workpapers from history or Trash (got role "${input.actorRole}")`);
  }
  const actor = requireActor(input.actor);
  const cleanId = validateClientUuid(input.clientUuid);
  const cleanRel = validateWorkpaperRelPath(input.relativePath);
  const mode = input.mode ?? 'in-place';
  const dirs = clientDirs(input.dataDir, cleanId);
  const index = loadIndex(dirs, cleanId);
  const record = getRecord(index, cleanRel);
  if (!record) fail('NOT_FOUND', `workpaper not found: "${cleanRel}"`);

  const rev = pickRevision(record, input.version);
  const blobPath = assertWithinDir(dirs.historyDir, join(dirs.historyDir, rev.blobName));
  const bytes = readRegularFileSync(blobPath);
  const actualSha = toHex(sha256(bytes));
  if (actualSha !== rev.sha256) {
    fail('SCHEMA', `history blob SHA-256 mismatch for "${cleanRel}" v${rev.version}`);
  }

  const targetRel = mode === 'side-by-side' ? buildSideBySidePath(cleanRel, rev.version) : cleanRel;
  const written = writeWorkpaperFile({
    dataDir: input.dataDir,
    clientUuid: cleanId,
    relativePath: targetRel,
    content: bytes,
    actor,
    note: `Restored from ${cleanRel} v${rev.version} (${mode})`,
    ...(input.now !== undefined ? { now: input.now } : {}),
  });
  return {
    clientUuid: cleanId,
    sourceRelativePath: cleanRel,
    restoredRelativePath: targetRel,
    restoredAbsolutePath: resolveSafeWorkpaperPath(dirs.workpapersDir, targetRel),
    restoredFromVersion: rev.version,
    newVersion: written.currentVersion,
    sha256: written.currentSha256,
    mode,
  };
}
