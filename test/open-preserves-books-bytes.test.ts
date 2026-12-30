import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, it } from 'node:test';
import { Books } from '../src/core/index.ts';
import { migrateSchemaWithBackup } from '../src/core/schema-migrate.ts';
import { main, type Io } from '../src/cli/main.ts';

const sha = (f: string): string => createHash('sha256').update(readFileSync(f)).digest('hex');

/** Turn a current books file back into the pre-#95 shape: migrations 1-5 only, no journal_by_type_ref. */
function downgradeToMigration5(path: string): void {
  const db = new DatabaseSync(path);
  db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
  db.exec('DROP TRIGGER migrations_no_delete');
  db.exec('DROP INDEX IF EXISTS journal_by_type_ref');
  db.exec('DELETE FROM migrations WHERE id >= 6');
  db.exec("CREATE TRIGGER migrations_no_delete BEFORE DELETE ON migrations BEGIN SELECT RAISE(ABORT, 'append-only: migrations'); END");
  db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
  db.close();
  for (const s of ['-wal', '-shm']) rmSync(path + s, { force: true });
}

function migrationIds(path: string): number[] {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    return db.prepare('SELECT id FROM migrations ORDER BY id').all().map((r) => Number(r['id']));
  } finally {
    db.close();
  }
}

describe('opening existing books never rewrites books.sqlite', () => {
  it('leaves a migration-5 books file byte-identical on open, and supersede lookups still work', () => {
    const dir = mkdtempSync(join(tmpdir(), 'sa-open-bytes-'));
    try {
      const path = join(dir, 'books.sqlite');
      const books = Books.create(path, { name: 'Bytes' });
      books.addActor({ handle: 'pat', kind: 'human', displayName: 'Pat' });
      books.close();
      downgradeToMigration5(path);
      assert.deepEqual(migrationIds(path), [1, 2, 3, 4, 5]);
      const before = sha(path);
      const reopened = Books.open(path);
      assert.equal(reopened.verify().ok, true);
      assert.equal(reopened.status().name, 'Bytes');
      reopened.close();
      assert.equal(sha(path), before, 'Books.open rewrote an existing books.sqlite');
      assert.deepEqual(migrationIds(path), [1, 2, 3, 4, 5]);
      assert.equal(existsSync(path + '-wal') && readFileSync(path + '-wal').length > 0, false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('new books still get the journal(type, ref) index at creation', () => {
    const dir = mkdtempSync(join(tmpdir(), 'sa-new-idx-'));
    try {
      const path = join(dir, 'books.sqlite');
      Books.create(path, { name: 'New' }).close();
      assert.deepEqual(migrationIds(path), [1, 2, 3, 4, 5, 6]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('sa migrate-schema --backup-dir runs the explicit backup-and-migrate step from the CLI', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'sa-migrate-cli-'));
    try {
      const path = join(dir, 'books.sqlite');
      Books.create(path, { name: 'CliMigrate' }).close();
      downgradeToMigration5(path);
      const out: string[] = [];
      const io: Io = { out: (s) => out.push(s), err: (s) => out.push(s), interactive: false, prompt: () => Promise.resolve('') };
      const code = await main(['migrate-schema', '--backup-dir', join(dir, 'bk'), '--books', path], io);
      assert.equal(code, 0, out.join('\n'));
      assert.match(out.join('\n'), /Applied deferred schema migrations/);
      assert.deepEqual(migrationIds(path), [1, 2, 3, 4, 5, 6]);
      const again: string[] = [];
      const io2: Io = { ...io, out: (s) => again.push(s) };
      assert.equal(await main(['migrate-schema', '--backup-dir', join(dir, 'bk2'), '--books', path, '--json'], io2), 0);
      assert.match(again.join('\n'), /"migrated": false/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('explicit backup-and-migrate backs up first, then applies the deferred index', () => {
    const dir = mkdtempSync(join(tmpdir(), 'sa-migrate-'));
    try {
      const path = join(dir, 'books.sqlite');
      Books.create(path, { name: 'Migrate' }).close();
      downgradeToMigration5(path);
      const before = sha(path);
      const backupDir = join(dir, 'backups');
      const report = migrateSchemaWithBackup(path, backupDir);
      assert.equal(report.migrated, true);
      assert.deepEqual(report.appliedBefore, [1, 2, 3, 4, 5]);
      assert.deepEqual(report.appliedAfter, [1, 2, 3, 4, 5, 6]);
      assert.equal(report.backups.length >= 1, true);
      const backup = report.backups.find((b: { file: string }) => b.file === path);
      assert.ok(backup);
      assert.equal(sha(backup.backup), before, 'backup is not the pre-migration file');
      assert.equal(readdirSync(backupDir).length, report.backups.length);
      const again = migrateSchemaWithBackup(path, backupDir);
      assert.equal(again.migrated, false);
      const opened = Books.open(path);
      assert.equal(opened.verify().ok, true);
      opened.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
