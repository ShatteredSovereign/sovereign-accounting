/**
 * 1-click full-fidelity portable backup, SHA-256 manifest verification, and verified restore
 * for books.sqlite + sources/ (zero SaaS lock-in, FM-006, FM-008, FM-025, FM-031).
 */
import { randomBytes } from 'node:crypto';
import {
  closeSync,
  constants,
  fstatSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, join, relative, sep } from 'node:path';
import { Books } from '../core/books.ts';
import { canonicalize, type Json } from '../core/canonical.ts';
import { fail } from '../core/errors.ts';
import { sha256, toHex } from '../core/hash.ts';

/** Versioned schema identifier for portable backup manifests. */
export const BACKUP_MANIFEST_VERSION = 'sovereign.backup-manifest.v1' as const;

/** One hashed file entry inside a portable backup manifest. */
export interface BackupFileEntry {
  readonly path: string;
  readonly bytes: number;
  readonly sha256: string;
}

/** Deterministic SHA-256 backup manifest bound to the books head hash. */
export interface BackupManifest {
  readonly schemaVersion: typeof BACKUP_MANIFEST_VERSION;
  readonly createdAt: string;
  readonly booksName: string;
  readonly booksHeadSeq: number;
  readonly booksHeadHash: string;
  readonly files: readonly BackupFileEntry[];
  readonly manifestSha256: string;
}

/** Result of verifying a portable backup directory against its manifest. */
export interface BackupVerifyResult {
  readonly ok: boolean;
  readonly manifest: BackupManifest | null;
  readonly problems: readonly string[];
}

function readRegularBytes(filePath: string): Buffer {
  const st = lstatSync(filePath);
  if (st.isSymbolicLink() || !st.isFile()) {
    fail('NOT_ALLOWED', `refusing symlink or non-regular file: "${filePath}"`);
  }
  const noFollow = typeof constants.O_NOFOLLOW === 'number' ? constants.O_NOFOLLOW : 0;
  const fd = openSync(filePath, constants.O_RDONLY | noFollow);
  try {
    const fst = fstatSync(fd);
    if (!fst.isFile()) fail('NOT_ALLOWED', `non-regular file descriptor: "${filePath}"`);
    return readFileSync(fd);
  } finally {
    closeSync(fd);
  }
}

function writeAtomic(targetPath: string, data: Buffer | string): void {
  mkdirSync(dirname(targetPath), { recursive: true });
  const tmpPath = join(dirname(targetPath), `.${basename(targetPath)}.${randomBytes(6).toString('hex')}.tmp`);
  try {
    const fd = openSync(tmpPath, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, 0o600);
    try {
      writeFileSync(fd, data);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    renameSync(tmpPath, targetPath);
  } catch (err) {
    try {
      unlinkSync(tmpPath);
    } catch {
      // intentional-fallback: temp file may not exist on open failure
    }
    throw err;
  }
}

function collectFilesRecursive(rootReal: string, dir: string, out: string[]): void {
  const names = readdirSync(dir).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  for (const name of names) {
    const full = join(dir, name);
    const st = lstatSync(full);
    if (st.isSymbolicLink()) fail('NOT_ALLOWED', `symlink refused in backup tree: "${full}"`);
    if (st.isDirectory()) collectFilesRecursive(rootReal, full, out);
    else if (st.isFile()) out.push(relative(rootReal, full).split(sep).join('/'));
  }
}

function computeManifestHash(body: Omit<BackupManifest, 'manifestSha256'>): string {
  return toHex(sha256(canonicalize(JSON.parse(JSON.stringify(body)) as Json)));
}

function hasSourcesDir(sourcesDir: string): boolean {
  try {
    return lstatSync(sourcesDir).isDirectory();
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw err;
  }
}

function copySourcesDir(sourcesDir: string, backupDir: string, entries: BackupFileEntry[]): void {
  if (!hasSourcesDir(sourcesDir)) return;
  const realSources = realpathSync(sourcesDir);
  const relFiles: string[] = [];
  collectFilesRecursive(realSources, realSources, relFiles);
  for (const rel of relFiles) {
    const bytes = readRegularBytes(join(realSources, rel));
    const destRel = `sources/${rel}`;
    writeAtomic(join(backupDir, destRel), bytes);
    entries.push({ path: destRel, bytes: bytes.byteLength, sha256: toHex(sha256(bytes)) });
  }
}

function copyBookAndSources(booksDir: string, backupDir: string): BackupFileEntry[] {
  const entries: BackupFileEntry[] = [];
  const dbBytes = readRegularBytes(join(booksDir, 'books.sqlite'));
  writeAtomic(join(backupDir, 'books.sqlite'), dbBytes);
  entries.push({ path: 'books.sqlite', bytes: dbBytes.byteLength, sha256: toHex(sha256(dbBytes)) });
  copySourcesDir(join(booksDir, 'sources'), backupDir, entries);
  return entries.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

/**
 * Create a 1-click full-fidelity portable backup of books.sqlite + sources/ with a
 * deterministic RFC 8785 SHA-256 manifest bound to the books head hash (FM-025).
 */
export function createPortableBackup(
  booksPath: string,
  backupDir: string,
  createdAt: string = new Date().toISOString(),
): BackupManifest {
  const books = Books.open(booksPath);
  let status: ReturnType<Books['status']>;
  try {
    status = books.status();
  } finally {
    books.close();
  }
  mkdirSync(backupDir, { recursive: true });
  const files = copyBookAndSources(dirname(realpathSync(booksPath)), realpathSync(backupDir));
  const body: Omit<BackupManifest, 'manifestSha256'> = {
    schemaVersion: BACKUP_MANIFEST_VERSION,
    createdAt,
    booksName: status.name,
    booksHeadSeq: status.head.seq,
    booksHeadHash: status.head.hash,
    files,
  };
  const manifest: BackupManifest = { ...body, manifestSha256: computeManifestHash(body) };
  writeAtomic(join(backupDir, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
  return manifest;
}

function verifySingleEntry(backupReal: string, entry: BackupFileEntry): string | null {
  if (entry.path.includes('..') || entry.path.startsWith('/')) {
    return `unsafe manifest path: "${entry.path}"`;
  }
  try {
    const bytes = readRegularBytes(join(backupReal, entry.path));
    const actualHash = toHex(sha256(bytes));
    if (bytes.byteLength !== entry.bytes || actualHash !== entry.sha256) {
      return `hash/size mismatch on "${entry.path}"`;
    }
    return null;
  } catch {
    return `missing or unreadable file "${entry.path}"`;
  }
}

function verifyManifestEntries(backupReal: string, manifest: BackupManifest): string[] {
  const problems: string[] = [];
  const expectedPaths = new Set<string>();
  for (const entry of manifest.files) {
    expectedPaths.add(entry.path);
    const issue = verifySingleEntry(backupReal, entry);
    if (issue !== null) problems.push(issue);
  }
  const actualFiles: string[] = [];
  collectFilesRecursive(backupReal, backupReal, actualFiles);
  for (const rel of actualFiles) {
    if (rel !== 'manifest.json' && !expectedPaths.has(rel)) {
      problems.push(`unexpected extra file "${rel}"`);
    }
  }
  return problems;
}

/** Verify a portable backup directory against its manifest.json (detects missing, extra, or tampered files). */
export function verifyPortableBackup(backupDir: string): BackupVerifyResult {
  const st = lstatSync(backupDir);
  if (st.isSymbolicLink() || !st.isDirectory()) {
    return { ok: false, manifest: null, problems: ['backupDir is not a regular directory'] };
  }
  const backupReal = realpathSync(backupDir);
  let manifest: BackupManifest;
  try {
    manifest = JSON.parse(readRegularBytes(join(backupReal, 'manifest.json')).toString('utf8')) as BackupManifest;
  } catch {
    return { ok: false, manifest: null, problems: ['missing or unreadable manifest.json'] };
  }
  const { manifestSha256, ...body } = manifest;
  const problems: string[] = [];
  if (computeManifestHash(body) !== manifestSha256) {
    problems.push('manifestSha256 integrity check failed');
  }
  problems.push(...verifyManifestEntries(backupReal, manifest));
  return { ok: problems.length === 0, manifest, problems };
}

/** Fail-closed restore drill: verifies backup integrity first, then restores atomically to targetDir. */
export function restorePortableBackup(backupDir: string, targetDir: string): BackupManifest {
  const check = verifyPortableBackup(backupDir);
  if (!check.ok || check.manifest === null) {
    fail('CONFLICT', `refusing to restore invalid backup: ${check.problems.join('; ')}`);
  }
  mkdirSync(targetDir, { recursive: true });
  const backupReal = realpathSync(backupDir);
  const targetReal = realpathSync(targetDir);
  for (const entry of check.manifest.files) {
    const bytes = readRegularBytes(join(backupReal, entry.path));
    writeAtomic(join(targetReal, entry.path), bytes);
  }
  return check.manifest;
}
