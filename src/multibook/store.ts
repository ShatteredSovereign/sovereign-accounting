/**
 * Durable per-client SQLite companion store for Multi-Book Policy Lenses & Adjustments.
 * Isolated per books.sqlite file; rejects symlinks (FM-031).
 */
import { randomUUID } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fail } from '../core/errors.ts';
import { createCustomLens } from './engine.ts';
import type { LensAdjustment, LensAdjustmentInput, PolicyLens } from './types.ts';
import { validateLensAdjustment } from './validate.ts';

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS custom_lenses (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  version TEXT NOT NULL,
  description TEXT NOT NULL,
  rules_json TEXT NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS lens_adjustments (
  id TEXT PRIMARY KEY,
  lens_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  debit_account TEXT NOT NULL,
  credit_account TEXT NOT NULL,
  amount_cents TEXT NOT NULL,
  rationale TEXT NOT NULL,
  effective_date TEXT NOT NULL,
  authority_ref TEXT NOT NULL,
  reversible INTEGER NOT NULL,
  tax_diff_kind TEXT NOT NULL
) STRICT;
`;

function colStr(row: Record<string, unknown>, key: string): string {
  const v = row[key];
  return typeof v === 'string' ? v : '';
}

function colNum(row: Record<string, unknown>, key: string): number {
  const v = row[key];
  return typeof v === 'number' ? v : 0;
}

/** Derives the companion multibook SQLite path beside a books.sqlite file. */
export function multiBookStorePath(booksPath: string): string {
  return `${resolve(booksPath)}.multibook.sqlite`;
}

/** Durable per-client store for custom policy lenses and lens adjustments. */
export class MultiBookStore {
  private readonly db: DatabaseSync;

  private constructor(db: DatabaseSync) {
    this.db = db;
  }

  /** Opens the per-client MultiBookStore companion DB beside booksPath. */
  static open(booksPath: string): MultiBookStore {
    const dbPath = multiBookStorePath(booksPath);
    if (existsSync(dbPath) && lstatSync(dbPath).isSymbolicLink()) {
      fail('INVALID_INPUT', 'MultiBookStore path must not be a symlink');
    }
    mkdirSync(dirname(dbPath), { recursive: true });
    const db = new DatabaseSync(dbPath);
    db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL;');
    db.exec(SCHEMA_SQL);
    return new MultiBookStore(db);
  }

  /** Closes the underlying SQLite connection. */
  close(): void {
    this.db.close();
  }

  /** Saves or updates a custom named policy lens. */
  saveCustomLens(input: {
    readonly id: string;
    readonly name: string;
    readonly version?: string;
    readonly description?: string;
    readonly rules?: readonly string[];
  }): PolicyLens {
    const lens = createCustomLens(input);
    this.db
      .prepare('INSERT OR REPLACE INTO custom_lenses (id, name, version, description, rules_json) VALUES (?, ?, ?, ?, ?)')
      .run(lens.id, lens.name, lens.version, lens.description, JSON.stringify(lens.rules));
    return lens;
  }

  /** Lists all custom policy lenses saved for this client. */
  listCustomLenses(): PolicyLens[] {
    const rows = this.db.prepare('SELECT id, name, version, description, rules_json FROM custom_lenses ORDER BY id').all();
    return rows.map((r) => ({
      id: colStr(r, 'id'),
      name: colStr(r, 'name'),
      kind: 'custom',
      version: colStr(r, 'version'),
      description: colStr(r, 'description'),
      isCustom: true,
      rules: JSON.parse(colStr(r, 'rules_json')) as string[],
    }));
  }

  /** Appends a validated non-destructive lens adjustment entry. */
  addAdjustment(input: LensAdjustmentInput): LensAdjustment {
    const adj = validateLensAdjustment(input, `ladj-${randomUUID().slice(0, 8)}`);
    this.db
      .prepare(
        `INSERT INTO lens_adjustments
         (id, lens_id, kind, debit_account, credit_account, amount_cents, rationale, effective_date, authority_ref, reversible, tax_diff_kind)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        adj.id, adj.lensId, adj.kind, adj.debitAccount, adj.creditAccount,
        adj.amountCents.toString(), adj.rationale, adj.effectiveDate,
        adj.authorityRef, adj.reversible ? 1 : 0, adj.taxDiffKind,
      );
    return adj;
  }

  /** Lists all saved lens adjustments, optionally filtered by lensId. */
  listAdjustments(lensId?: string): LensAdjustment[] {
    const rows = lensId === undefined
      ? this.db.prepare('SELECT * FROM lens_adjustments ORDER BY effective_date, id').all()
      : this.db.prepare('SELECT * FROM lens_adjustments WHERE lens_id = ? ORDER BY effective_date, id').all(lensId);
    return rows.map((r) => ({
      id: colStr(r, 'id'),
      lensId: colStr(r, 'lens_id'),
      kind: colStr(r, 'kind') as LensAdjustment['kind'],
      debitAccount: colStr(r, 'debit_account'),
      creditAccount: colStr(r, 'credit_account'),
      amountCents: BigInt(colStr(r, 'amount_cents')),
      rationale: colStr(r, 'rationale'),
      effectiveDate: colStr(r, 'effective_date'),
      authorityRef: colStr(r, 'authority_ref'),
      reversible: colNum(r, 'reversible') === 1,
      taxDiffKind: colStr(r, 'tax_diff_kind') as 'permanent' | 'temporary',
    }));
  }
}
