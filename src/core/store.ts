/**
 * The SQLite connection: opening, pragmas, migrations, transactions and a statement cache.
 *
 * Everything else talks to the database through `Store`, so the choice of node:sqlite, its
 * settings and the one-writer rule live here and nowhere else. Integers are always read as
 * bigint, so a large amount can never be truncated on its way out of the database.
 */
import { existsSync } from 'node:fs';
import { DatabaseSync, type SQLInputValue, type SQLOutputValue, type StatementSync } from 'node:sqlite';
import { fail, SaError } from './errors.ts';
import { BOOTSTRAP_SQL, DEFERRED_FROM_MIGRATION, MIGRATIONS } from './schema.ts';

export type Row = Record<string, SQLOutputValue>;

/** Options for opening or creating a SQLite Store. */
export interface StoreOptions {
  /** Create a new file. Refuses if the file already exists. */
  create?: boolean;
  /** How long a writer waits for another writer before giving up. Default 5000 ms. */
  busyTimeoutMs?: number;
  /** Timestamp used when recording applied migrations. */
  now?: () => string;
  /**
   * Apply migrations that are deferred for existing books files (see DEFERRED_FROM_MIGRATION).
   * Only the explicit backup-and-migrate step sets this. Opening books never does.
   */
  applyDeferredMigrations?: boolean;
  /** Build only the schema recorded by migrations up to this id (verify's scratch copy). */
  schemaThroughMigration?: number;
  /** Internal: set by Store when the file did not exist before this open (a newly created books file). */
  fresh?: boolean;
}

/** Thin transactional wrapper around Node 24's built-in SQLite DatabaseSync. */
export class Store {
  readonly path: string;
  readonly db: DatabaseSync;
  private readonly cache = new Map<string, StatementSync>();
  private depth = 0;

  private static assertFileState(path: string, create: boolean): void {
    if (path === ':memory:') return;
    if (create && existsSync(path)) fail('DUPLICATE', `books file already exists: ${path}`);
    if (!create && !existsSync(path)) fail('NOT_FOUND', `no books file at ${path}`);
  }

  constructor(path: string, options: StoreOptions = {}) {
    Store.assertFileState(path, options.create === true);
    const fresh = options.create === true || path === ':memory:' || options.fresh === true;
    this.path = path;
    const DEFAULT_BUSY_TIMEOUT_MS = 5000;
    this.db = new DatabaseSync(path, { enableForeignKeyConstraints: true, timeout: options.busyTimeoutMs ?? DEFAULT_BUSY_TIMEOUT_MS });
    if (path !== ':memory:') {
      this.db.exec('PRAGMA journal_mode = WAL');
      this.db.exec('PRAGMA synchronous = FULL');
    }
    this.migrate(options.now ?? (() => new Date().toISOString()), fresh || options.applyDeferredMigrations === true, options.schemaThroughMigration);
  }

  /** A cached prepared statement that reads integers as bigint. */
  stmt(sql: string): StatementSync {
    let s = this.cache.get(sql);
    if (!s) {
      s = this.db.prepare(sql);
      s.setReadBigInts(true);
      this.cache.set(sql, s);
    }
    return s;
  }

  get(sql: string, ...params: SQLInputValue[]): Row | undefined {
    return this.stmt(sql).get(...params);
  }

  all(sql: string, ...params: SQLInputValue[]): Row[] {
    return this.stmt(sql).all(...params);
  }

  run(sql: string, ...params: SQLInputValue[]): void {
    this.stmt(sql).run(...params);
  }

  /**
   * Run fn in one write transaction. BEGIN IMMEDIATE takes the write lock up front, so two writers
   * can never both read the same chain head and fork the journal. Nested calls join the outer
   * transaction, which lets callers batch thousands of postings into one commit.
   */
  tx<T>(fn: () => T): T {
    if (this.depth > 0) {
      // A nested call gets its own savepoint, so if it fails, only its own writes are undone, even
      // when the caller catches the error and lets the outer batch commit. Without this, a write
      // that failed after its journal row was appended could leave that row with no matching data.
      const name = `nested_${this.depth}`;
      this.db.exec(`SAVEPOINT ${name}`);
      this.depth++;
      try {
        const result = fn();
        this.db.exec(`RELEASE ${name}`);
        return result;
      } catch (err) {
        this.db.exec(`ROLLBACK TO ${name}`);
        this.db.exec(`RELEASE ${name}`);
        throw err;
      } finally {
        this.depth--;
      }
    }
    this.db.exec('BEGIN IMMEDIATE');
    this.depth = 1;
    try {
      const result = fn();
      this.db.exec('COMMIT');
      return result;
    } catch (err) {
      if (this.db.isTransaction) this.db.exec('ROLLBACK');
      throw err;
    } finally {
      this.depth = 0;
    }
  }

  close(): void {
    this.cache.clear();
    if (this.db.isOpen) this.db.close();
  }

  private migrate(now: () => string, applyDeferred: boolean, through?: number): void {
    this.db.exec(BOOTSTRAP_SQL);
    const applied = this.all('SELECT id, name, sha256 FROM migrations ORDER BY id');
    checkAppliedMigrations(applied);
    for (const m of MIGRATIONS.slice(applied.length)) {
      if (stopsBefore(m.id, applyDeferred, through)) break;
      try {
        this.tx(() => {
          this.db.exec(m.sql);
          this.run('INSERT INTO migrations(id, name, sha256, applied_at) VALUES (?, ?, ?, ?)', m.id, m.name, m.sha256, now());
        });
      } catch (err) {
        throw new SaError('SCHEMA', `could not apply migration ${m.id}: ${(err as Error).message}`);
      }
    }
  }
}

/** Every migration the books file records must be one this version knows, with the same SQL hash. */
function checkAppliedMigrations(applied: Row[]): void {
  for (const row of applied) {
    const known = MIGRATIONS.find((m) => BigInt(m.id) === row.id);
    if (!known) fail('SCHEMA', `books file has migration ${String(row.id)}, which this version does not know; upgrade sovereign-accounting`);
    if (known.sha256 !== row.sha256) fail('SCHEMA', `migration ${known.id} in the books file does not match this version's schema`);
  }
}

/**
 * Whether migration `id` must not be applied now. An existing books file is never rewritten just
 * because it was opened: deferred migrations (performance-only additions such as the journal(type, ref)
 * index) wait for the explicit backup-and-migrate step. `through` limits verify's scratch schema.
 */
function stopsBefore(id: number, applyDeferred: boolean, through: number | undefined): boolean {
  if (!applyDeferred && id >= DEFERRED_FROM_MIGRATION) return true;
  return through !== undefined && id > through;
}

/** Coerces a SQLite integer output column to a safe JS number. */
export function num(v: SQLOutputValue | undefined): number {
  if (typeof v === 'bigint') return Number(v);
  if (typeof v === 'number') return v;
  throw new SaError('SCHEMA', `expected an integer column, got ${typeof v}`);
}

/** Coerces a SQLite integer output column to a bigint. */
export function big(v: SQLOutputValue | undefined): bigint {
  if (typeof v === 'bigint') return v;
  if (typeof v === 'number') return BigInt(v);
  throw new SaError('SCHEMA', `expected an integer column, got ${typeof v}`);
}

/** Coerces a SQLite text output column to a string. */
export function str(v: SQLOutputValue | undefined): string {
  if (typeof v === 'string') return v;
  throw new SaError('SCHEMA', `expected a text column, got ${typeof v}`);
}


/** Coerces a nullable SQLite integer output column to number or null. */
export function numOrNull(v: SQLOutputValue | undefined): number | null {
  return v === null || v === undefined ? null : num(v);
}

/** Coerces a SQLite BLOB output column to a Buffer. */
export function bytes(v: SQLOutputValue | undefined): Buffer {
  if (v instanceof Uint8Array) return Buffer.from(v);
  throw new SaError('SCHEMA', `expected a blob column, got ${typeof v}`);
}

/** Coerces a nullable SQLite BLOB output column to Buffer or null. */
export function bytesOrNull(v: SQLOutputValue | undefined): Buffer | null {
  return v === null || v === undefined ? null : bytes(v);
}
