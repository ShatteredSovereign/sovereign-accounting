/**
 * Durable per-client SQLite companion store for Assurance Engagement Profiles and Proposed JEs.
 * Isolated per books.sqlite file; rejects symlinks (FM-031).
 */
import { existsSync, lstatSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fail } from '../core/errors.ts';
import type { AssuranceEngagementProfile, ProposedJeLine, ProposedJeRecord } from './types.ts';

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS assurance_profiles (
  engagement_year INTEGER PRIMARY KEY,
  client_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  standard_code TEXT NOT NULL,
  overall_cents TEXT NOT NULL,
  performance_cents TEXT NOT NULL,
  trivial_cents TEXT NOT NULL,
  procedures_json TEXT NOT NULL,
  letters_json TEXT NOT NULL,
  signoff_json TEXT NOT NULL,
  updated_at TEXT NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS proposed_jes (
  id TEXT PRIMARY KEY,
  engagement_year INTEGER NOT NULL,
  entry_date TEXT NOT NULL,
  memo TEXT NOT NULL,
  rationale TEXT NOT NULL,
  misstatement_kind TEXT NOT NULL,
  prior_carryover_cents TEXT NOT NULL,
  lines_json TEXT NOT NULL,
  status TEXT NOT NULL,
  proposed_by TEXT NOT NULL,
  proposed_at TEXT NOT NULL,
  decided_by TEXT,
  decided_at TEXT,
  decision_note TEXT,
  posted_proposal_id INTEGER,
  posted_entry_number INTEGER
) STRICT;
`;

interface SerializedLine {
  readonly account: string;
  readonly amountCents: string;
  readonly memo?: string;
}

function colStr(row: Record<string, unknown>, key: string): string {
  const v = row[key];
  return typeof v === 'string' ? v : '';
}

function colOptStr(row: Record<string, unknown>, key: string): string | undefined {
  const v = row[key];
  return typeof v === 'string' ? v : undefined;
}

function colNum(row: Record<string, unknown>, key: string): number {
  const v = row[key];
  return typeof v === 'number' ? v : 0;
}

function colOptNum(row: Record<string, unknown>, key: string): number | undefined {
  const v = row[key];
  return typeof v === 'number' ? v : undefined;
}

/** Derives the companion assurance SQLite path beside a books.sqlite file. */
export function assuranceStorePath(booksPath: string): string {
  return `${resolve(booksPath)}.assurance.sqlite`;
}

function serializeLines(lines: readonly ProposedJeLine[]): string {
  return JSON.stringify(lines.map((l) => ({ account: l.account, amountCents: l.amountCents.toString(), memo: l.memo })));
}

function deserializeLines(raw: string): ProposedJeLine[] {
  const parsed = JSON.parse(raw) as SerializedLine[];
  return parsed.map((l) => ({
    account: l.account,
    amountCents: BigInt(l.amountCents),
    ...(l.memo !== undefined ? { memo: l.memo } : {}),
  }));
}

function mapProfileRow(r: Record<string, unknown>): AssuranceEngagementProfile {
  return {
    clientId: colStr(r, 'client_id'),
    engagementYear: colNum(r, 'engagement_year'),
    kind: colStr(r, 'kind') as AssuranceEngagementProfile['kind'],
    standardCode: colStr(r, 'standard_code') as AssuranceEngagementProfile['standardCode'],
    materiality: {
      overallMaterialityCents: BigInt(colStr(r, 'overall_cents')),
      performanceMaterialityCents: BigInt(colStr(r, 'performance_cents')),
      trivialThresholdCents: BigInt(colStr(r, 'trivial_cents')),
    },
    procedures: JSON.parse(colStr(r, 'procedures_json')) as AssuranceEngagementProfile['procedures'],
    letters: JSON.parse(colStr(r, 'letters_json')) as AssuranceEngagementProfile['letters'],
    signoffGates: JSON.parse(colStr(r, 'signoff_json')) as AssuranceEngagementProfile['signoffGates'],
    updatedAt: colStr(r, 'updated_at'),
  };
}

function mapOptionalJeFields(r: Record<string, unknown>): Partial<ProposedJeRecord> {
  const decidedBy = colOptStr(r, 'decided_by');
  const decidedAt = colOptStr(r, 'decided_at');
  const decisionNote = colOptStr(r, 'decision_note');
  const postedProposalId = colOptNum(r, 'posted_proposal_id');
  const postedEntryNumber = colOptNum(r, 'posted_entry_number');
  return {
    ...(decidedBy !== undefined ? { decidedBy } : {}),
    ...(decidedAt !== undefined ? { decidedAt } : {}),
    ...(decisionNote !== undefined ? { decisionNote } : {}),
    ...(postedProposalId !== undefined ? { postedProposalId } : {}),
    ...(postedEntryNumber !== undefined ? { postedEntryNumber } : {}),
  };
}

function mapJeRow(r: Record<string, unknown>): ProposedJeRecord {
  return {
    id: colStr(r, 'id'),
    engagementYear: colNum(r, 'engagement_year'),
    date: colStr(r, 'entry_date'),
    memo: colStr(r, 'memo'),
    rationale: colStr(r, 'rationale'),
    misstatementKind: colStr(r, 'misstatement_kind') as ProposedJeRecord['misstatementKind'],
    priorPeriodCarryoverCents: BigInt(colStr(r, 'prior_carryover_cents')),
    lines: deserializeLines(colStr(r, 'lines_json')),
    status: colStr(r, 'status') as ProposedJeRecord['status'],
    proposedBy: colStr(r, 'proposed_by'),
    proposedAt: colStr(r, 'proposed_at'),
    ...mapOptionalJeFields(r),
  };
}

/** Durable per-client SQLite store for Assurance profiles and Proposed JEs. */
export class AssuranceStore {
  private readonly db: DatabaseSync;

  private constructor(db: DatabaseSync) {
    this.db = db;
  }

  /** Opens the per-client AssuranceStore companion DB beside booksPath. */
  static open(booksPath: string): AssuranceStore {
    const dbPath = assuranceStorePath(booksPath);
    if (existsSync(dbPath) && lstatSync(dbPath).isSymbolicLink()) {
      fail('INVALID_INPUT', 'AssuranceStore path must not be a symlink');
    }
    mkdirSync(dirname(dbPath), { recursive: true });
    const db = new DatabaseSync(dbPath);
    db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL;');
    db.exec(SCHEMA_SQL);
    return new AssuranceStore(db);
  }

  /** Closes the underlying SQLite connection. */
  close(): void {
    this.db.close();
  }

  /** Saves or updates an assurance engagement profile for a year. */
  saveProfile(profile: AssuranceEngagementProfile): void {
    this.db
      .prepare(
        `INSERT OR REPLACE INTO assurance_profiles
         (engagement_year, client_id, kind, standard_code, overall_cents, performance_cents, trivial_cents, procedures_json, letters_json, signoff_json, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        profile.engagementYear, profile.clientId, profile.kind, profile.standardCode,
        profile.materiality.overallMaterialityCents.toString(),
        profile.materiality.performanceMaterialityCents.toString(),
        profile.materiality.trivialThresholdCents.toString(),
        JSON.stringify(profile.procedures), JSON.stringify(profile.letters),
        JSON.stringify(profile.signoffGates), profile.updatedAt,
      );
  }

  /** Retrieves the assurance profile for a specific engagement year, or the latest if omitted. */
  getProfile(engagementYear?: number): AssuranceEngagementProfile | null {
    const row = engagementYear !== undefined
      ? this.db.prepare('SELECT * FROM assurance_profiles WHERE engagement_year = ?').get(engagementYear)
      : this.db.prepare('SELECT * FROM assurance_profiles ORDER BY engagement_year DESC LIMIT 1').get();
    return row !== undefined ? mapProfileRow(row) : null;
  }

  /** Saves or updates a proposed journal entry record. */
  saveProposedJe(record: ProposedJeRecord): void {
    this.db
      .prepare(
        `INSERT OR REPLACE INTO proposed_jes
         (id, engagement_year, entry_date, memo, rationale, misstatement_kind, prior_carryover_cents, lines_json, status, proposed_by, proposed_at, decided_by, decided_at, decision_note, posted_proposal_id, posted_entry_number)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        record.id, record.engagementYear, record.date, record.memo, record.rationale,
        record.misstatementKind, record.priorPeriodCarryoverCents.toString(),
        serializeLines(record.lines), record.status, record.proposedBy, record.proposedAt,
        record.decidedBy ?? null, record.decidedAt ?? null, record.decisionNote ?? null,
        record.postedProposalId ?? null, record.postedEntryNumber ?? null,
      );
  }

  /** Fetches a single proposed JE by ID. */
  getProposedJe(id: string): ProposedJeRecord | null {
    const row = this.db.prepare('SELECT * FROM proposed_jes WHERE id = ?').get(id);
    return row !== undefined ? mapJeRow(row) : null;
  }

  /** Lists all proposed JEs, optionally scoped to an engagement year. */
  listProposedJes(engagementYear?: number): ProposedJeRecord[] {
    const rows = engagementYear !== undefined
      ? this.db.prepare('SELECT * FROM proposed_jes WHERE engagement_year = ? ORDER BY entry_date, id').all(engagementYear)
      : this.db.prepare('SELECT * FROM proposed_jes ORDER BY engagement_year DESC, entry_date, id').all();
    return rows.map(mapJeRow);
  }
}
