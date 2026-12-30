/**
 * Explicit backup-and-migrate step for deferred schema migrations.
 *
 * Opening an existing books file never applies deferred migrations (see DEFERRED_FROM_MIGRATION), so an
 * update or launch leaves books.sqlite byte-identical. This step is the only way an existing file gets
 * them: it first copies books.sqlite and any -wal/-shm sidecars into a backup directory and verifies
 * every copy by SHA-256, then applies the deferred migrations.
 */
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fail } from './errors.ts';
import { Store } from './store.ts';

/** One verified backup copy made before migrating. */
export interface SchemaBackupCopy {
  file: string;
  backup: string;
  sha256: string;
}

/** Result of the explicit backup-and-migrate step. */
export interface SchemaMigrationReport {
  books: string;
  appliedBefore: number[];
  appliedAfter: number[];
  migrated: boolean;
  backups: SchemaBackupCopy[];
}

function sha256Of(file: string): string {
  return createHash('sha256').update(readFileSync(file)).digest('hex');
}

function appliedMigrationIds(path: string): number[] {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    return db.prepare('SELECT id FROM migrations ORDER BY id').all().map((r) => Number(r['id']));
  } finally {
    db.close();
  }
}

function backupBooksFiles(path: string, backupDir: string): SchemaBackupCopy[] {
  mkdirSync(backupDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const backups: SchemaBackupCopy[] = [];
  for (const suffix of ['', '-wal', '-shm']) {
    const src = path + suffix;
    if (!existsSync(src)) continue;
    const dest = join(backupDir, `${basename(path)}${suffix}.before-migrate-${stamp}`);
    if (existsSync(dest)) fail('DUPLICATE', `backup already exists: ${dest}`);
    copyFileSync(src, dest);
    const digest = sha256Of(src);
    if (sha256Of(dest) !== digest) fail('SCHEMA', `backup copy of ${src} does not match the original`);
    backups.push({ file: src, backup: dest, sha256: digest });
  }
  return backups;
}

/** Back up a books file, then apply its deferred schema migrations. */
export function migrateSchemaWithBackup(path: string, backupDir: string, storeOptions: { busyTimeoutMs?: number } = {}): SchemaMigrationReport {
  if (!existsSync(path)) fail('NOT_FOUND', `no books file at ${path}`);
  const backups = backupBooksFiles(path, backupDir);
  const before = appliedMigrationIds(path);
  const store = new Store(path, { ...storeOptions, applyDeferredMigrations: true });
  store.close();
  const after = appliedMigrationIds(path);
  return { books: path, appliedBefore: before, appliedAfter: after, migrated: after.length > before.length, backups };
}
