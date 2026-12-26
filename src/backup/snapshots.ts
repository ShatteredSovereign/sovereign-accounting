/**
 * Atomic SQLite snapshot engine (VACUUM INTO + SHA-256 manifest + retention pruning
 * + drop-in hardware recovery) designed to play cleanly with firm nightly file-tree backups.
 */
import { randomBytes } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, renameSync, rmSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Books } from '../core/books.ts';
import { canonicalize, type Json } from '../core/canonical.ts';
import { fail } from '../core/errors.ts';
import { sha256, toHex } from '../core/hash.ts';
import { assertWithinDir, escapeSqlPathLiteral, readRegularFileSync, writeAtomicFile } from './fs-safe.ts';
import {
  SNAPSHOT_MANIFEST_VERSION,
  type CreateSnapshotOptions,
  type DataLayoutSummary,
  type RestoreSnapshotOptions,
  type RestoreSnapshotResult,
  type SnapshotManifest,
  type SnapshotRecord,
  type SnapshotTrigger,
  type SnapshotVerifyResult,
} from './types.ts';

const DEFAULT_RETENTION_LIMIT = 14;
const MAX_RETENTION_LIMIT = 365;
const VALID_TRIGGERS = new Set<string>(['manual', 'nightly', 'app-close']);

function snapshotPaths(dataDir: string): {
  dataDir: string;
  snapshotsDir: string;
  clientsDir: string;
  manifestPath: string;
} {
  const root = resolve(dataDir);
  const snapshotsDir = join(root, 'snapshots');
  const clientsDir = join(root, 'clients');
  return { dataDir: root, snapshotsDir, clientsDir, manifestPath: join(snapshotsDir, 'manifest.json') };
}

/** Ensures the plain user-chosen data directory layout exists (zero DPAPI, zero registry state). */
export function ensureDataLayout(dataDir: string): DataLayoutSummary {
  const paths = snapshotPaths(dataDir);
  mkdirSync(paths.snapshotsDir, { recursive: true });
  mkdirSync(paths.clientsDir, { recursive: true });
  const manifest = loadSnapshotManifestOrNull(paths.dataDir);
  const snapshots = manifest ? manifest.snapshots : [];
  return {
    ...paths,
    snapshotCount: snapshots.length,
    latestSnapshot: snapshots.at(-1) ?? null,
    zeroDpapi: true,
    zeroRegistryState: true,
  };
}

function computeManifestSha(payload: Omit<SnapshotManifest, 'manifestSha256'>): string {
  const jsonPayload: Json = {
    schemaVersion: payload.schemaVersion,
    updatedAt: payload.updatedAt,
    retentionLimit: payload.retentionLimit,
    snapshots: payload.snapshots.map((s) => ({
      id: s.id,
      fileName: s.fileName,
      relativePath: s.relativePath,
      createdAt: s.createdAt,
      bytes: s.bytes,
      sha256: s.sha256,
      booksName: s.booksName,
      booksHeadSeq: s.booksHeadSeq,
      booksHeadHash: s.booksHeadHash,
      trigger: s.trigger,
    })),
  };
  return toHex(sha256(canonicalize(jsonPayload)));
}

function validateRetentionLimit(raw: number | undefined): number {
  const value = raw ?? DEFAULT_RETENTION_LIMIT;
  if (!Number.isFinite(value) || !Number.isInteger(value) || value < 1 || value > MAX_RETENTION_LIMIT) {
    fail('INVALID_INPUT', `retentionLimit must be an integer between 1 and ${MAX_RETENTION_LIMIT}`);
  }
  return value;
}

function validateTrigger(raw: SnapshotTrigger | undefined): SnapshotTrigger {
  const t = raw ?? 'manual';
  if (!VALID_TRIGGERS.has(t)) fail('INVALID_INPUT', `invalid snapshot trigger: "${t}"`);
  return t;
}

function loadSnapshotManifestOrNull(dataDir: string): SnapshotManifest | null {
  const { snapshotsDir, manifestPath } = snapshotPaths(dataDir);
  if (!existsSync(manifestPath)) return null;
  const safePath = assertWithinDir(snapshotsDir, manifestPath);
  const raw = readRegularFileSync(safePath).toString('utf8');
  return JSON.parse(raw) as SnapshotManifest;
}

/** Loads and validates the snapshot manifest from <dataDir>/snapshots/manifest.json. */
export function loadSnapshotManifest(dataDir: string): SnapshotManifest | null {
  const manifest = loadSnapshotManifestOrNull(dataDir);
  if (manifest === null) return null;
  const { manifestSha256, ...body } = manifest;
  if ((manifest as { schemaVersion?: unknown }).schemaVersion !== SNAPSHOT_MANIFEST_VERSION) {
    fail('SCHEMA', `unexpected snapshot manifest schemaVersion: "${String((manifest as { schemaVersion?: unknown }).schemaVersion)}"`);
  }
  const expected = computeManifestSha(body);
  if (expected !== manifestSha256) {
    fail('SCHEMA', 'snapshot manifest SHA-256 mismatch (manifest may have been tampered)');
  }
  return manifest;
}

/** Lists all recorded snapshots in chronological order. */
export function listSnapshots(dataDir: string): readonly SnapshotRecord[] {
  const manifest = loadSnapshotManifest(dataDir);
  return manifest ? manifest.snapshots : [];
}

function vacuumIntoSnapshot(booksPath: string, tmpSnapshotPath: string): void {
  const resolvedBooks = resolve(booksPath);
  readRegularFileSync(resolvedBooks);
  const db = new DatabaseSync(resolvedBooks, { readOnly: true });
  try {
    db.exec(`VACUUM INTO ${escapeSqlPathLiteral(tmpSnapshotPath)}`);
  } finally {
    db.close();
  }
}

function inspectSnapshotBytes(snapshotBytes: Buffer): { name: string; headSeq: number; headHash: string } {
  const scratch = mkdtempSync(join(tmpdir(), 'sa-snap-check-'));
  const copyPath = join(scratch, 'books.sqlite');
  try {
    writeAtomicFile(copyPath, snapshotBytes);
    const books = Books.open(copyPath);
    try {
      const report = books.verify();
      if (!report.ok) {
        fail('SCHEMA', `snapshot failed ledger verification: ${report.problems.map((p) => p.message).join('; ')}`);
      }
      const status = books.status();
      return { name: status.name, headSeq: status.head.seq, headHash: status.head.hash };
    } finally {
      books.close();
    }
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

function pruneOldSnapshots(
  snapshotsDir: string,
  records: readonly SnapshotRecord[],
  retentionLimit: number,
): readonly SnapshotRecord[] {
  if (records.length <= retentionLimit) return records;
  const toDrop = records.slice(0, records.length - retentionLimit);
  for (const old of toDrop) {
    const candidate = join(snapshotsDir, old.fileName);
    if (existsSync(candidate)) {
      const safe = assertWithinDir(snapshotsDir, candidate);
      unlinkSync(safe);
    }
  }
  return records.slice(records.length - retentionLimit);
}

function buildSnapshotStamp(nowIso: string): string {
  const base = nowIso.split('.')[0] ?? nowIso;
  return `${base.replace(/[^0-9A-Za-z]/g, '')}Z`;
}

/**
 * Creates a self-contained single-file SQLite snapshot (zero -wal/-shm dependency) via VACUUM INTO,
 * verifies its hash chain, records it in manifest.json, and prunes beyond retentionLimit.
 */
export function createAtomicSnapshot(options: CreateSnapshotOptions): SnapshotRecord {
  const retentionLimit = validateRetentionLimit(options.retentionLimit);
  const trigger = validateTrigger(options.trigger);
  const layout = ensureDataLayout(options.dataDir);
  const nowIso = options.now ?? new Date().toISOString();
  const id = randomBytes(4).toString('hex');
  const fileName = `${buildSnapshotStamp(nowIso)}-${id}.snapshot`;
  const finalPath = join(layout.snapshotsDir, fileName);
  const tmpPath = join(layout.snapshotsDir, `.${fileName}.tmp`);

  try {
    vacuumIntoSnapshot(options.booksPath, tmpPath);
    renameSync(tmpPath, finalPath);
  } catch (err) {
    try { if (existsSync(tmpPath)) unlinkSync(tmpPath); } catch { /* intentional-fallback: cleanup tmp */ }
    throw err;
  }

  const bytesBuf = readRegularFileSync(finalPath);
  const digest = toHex(sha256(bytesBuf));
  const meta = inspectSnapshotBytes(bytesBuf);
  const record: SnapshotRecord = {
    id,
    fileName,
    relativePath: `snapshots/${fileName}`,
    createdAt: nowIso,
    bytes: bytesBuf.length,
    sha256: digest,
    booksName: meta.name,
    booksHeadSeq: meta.headSeq,
    booksHeadHash: meta.headHash,
    trigger,
  };

  const existing = loadSnapshotManifest(layout.dataDir)?.snapshots ?? [];
  const kept = pruneOldSnapshots(layout.snapshotsDir, [...existing, record], retentionLimit);
  const body = { schemaVersion: SNAPSHOT_MANIFEST_VERSION, updatedAt: nowIso, retentionLimit, snapshots: kept };
  const manifest: SnapshotManifest = { ...body, manifestSha256: computeManifestSha(body) };
  writeAtomicFile(layout.manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
  return record;
}

function verifySnapshotLedger(snapshotBytes: Buffer, expectedHeadHash: string, problems: string[]): {
  ledgerValid: boolean;
  headSeq: number | null;
  headHash: string | null;
} {
  try {
    const meta = inspectSnapshotBytes(snapshotBytes);
    if (meta.headHash !== expectedHeadHash) problems.push('books head hash does not match manifest');
    return { ledgerValid: meta.headHash === expectedHeadHash, headSeq: meta.headSeq, headHash: meta.headHash };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    problems.push(`failed to verify snapshot ledger: ${msg}`);
    return { ledgerValid: false, headSeq: null, headHash: null };
  }
}

/** Verifies a snapshot's manifest integrity, file SHA-256, byte count, and SQLite hash chain. */
export function verifySnapshot(dataDir: string, snapshotId: string): SnapshotVerifyResult {
  const { snapshotsDir } = snapshotPaths(dataDir);
  const problems: string[] = [];
  let manifest: SnapshotManifest | null;
  try {
    manifest = loadSnapshotManifest(dataDir);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return { ok: false, snapshotId, filePath: null, expectedSha256: null, actualSha256: null, ledgerValid: false, booksHeadSeq: null, booksHeadHash: null, problems: [msg] };
  }
  const rec = manifest?.snapshots.find((s) => s.id === snapshotId);
  if (!rec) {
    return { ok: false, snapshotId, filePath: null, expectedSha256: null, actualSha256: null, ledgerValid: false, booksHeadSeq: null, booksHeadHash: null, problems: [`snapshot not found: "${snapshotId}"`] };
  }
  const candidate = join(snapshotsDir, rec.fileName);
  if (!existsSync(candidate)) {
    return { ok: false, snapshotId, filePath: candidate, expectedSha256: rec.sha256, actualSha256: null, ledgerValid: false, booksHeadSeq: null, booksHeadHash: null, problems: [`snapshot file missing: "${rec.fileName}"`] };
  }
  const safePath = assertWithinDir(snapshotsDir, candidate);
  const buf = readRegularFileSync(safePath);
  const actualSha = toHex(sha256(buf));
  if (buf.length !== rec.bytes) problems.push(`byte size mismatch: expected ${rec.bytes}, got ${buf.length}`);
  if (actualSha !== rec.sha256) problems.push(`SHA-256 mismatch: expected ${rec.sha256}, got ${actualSha}`);
  const ledger = verifySnapshotLedger(buf, rec.booksHeadHash, problems);
  return {
    ok: problems.length === 0,
    snapshotId,
    filePath: safePath,
    expectedSha256: rec.sha256,
    actualSha256: actualSha,
    ledgerValid: ledger.ledgerValid,
    booksHeadSeq: ledger.headSeq,
    booksHeadHash: ledger.headHash,
    problems,
  };
}

/** Drop-in hardware recovery: verifies a snapshot and restores books.sqlite into targetDir. */
export function restoreSnapshot(options: RestoreSnapshotOptions): RestoreSnapshotResult {
  const check = verifySnapshot(options.dataDir, options.snapshotId);
  if (!check.ok || check.filePath === null || check.actualSha256 === null) {
    fail('SCHEMA', `refusing to restore invalid snapshot "${options.snapshotId}": ${check.problems.join('; ')}`);
  }
  const targetDir = resolve(options.targetDir);
  mkdirSync(targetDir, { recursive: true });
  const targetBooks = join(targetDir, 'books.sqlite');
  if (existsSync(targetBooks)) {
    if (lstatSync(targetBooks).isSymbolicLink()) fail('NOT_ALLOWED', `target is a symlink: "${targetBooks}"`);
    if (!options.overwrite) fail('DUPLICATE', `target books already exist: "${targetBooks}" (pass overwrite: true)`);
  }
  const bytes = readRegularFileSync(check.filePath);
  writeAtomicFile(targetBooks, bytes);
  const restoredDigest = toHex(sha256(readRegularFileSync(targetBooks)));
  if (restoredDigest !== check.actualSha256) {
    fail('SCHEMA', 'restored snapshot SHA-256 verification failed');
  }
  const meta = inspectSnapshotBytes(readRegularFileSync(targetBooks));
  return {
    restoredBooksPath: targetBooks,
    snapshotId: options.snapshotId,
    sha256: restoredDigest,
    booksHeadSeq: meta.headSeq,
    booksHeadHash: meta.headHash,
    verified: true,
  };
}
