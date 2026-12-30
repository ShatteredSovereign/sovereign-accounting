/**
 * The database schema, as an ordered list of migrations.
 *
 * Every domain table is append-only and every domain row carries the journal sequence number of
 * the event that created it. The triggers below make the database itself refuse edits, deletes,
 * out-of-order journal rows, rows written without their journal event, and sign-offs or postings by
 * anyone who is not a human actor. Code checks the same rules first so people get a clear message;
 * the triggers are the backstop for anything that talks to the file directly.
 *
 * A migration is never edited after release. Its sha-256 is stored when it is applied, and opening
 * a books file whose recorded migration hash differs from the code's refuses to continue.
 */
import { sha256, toHex } from './hash.ts';

// The P0 list is frozen: migration 1's SQL (and so its recorded hash) is generated from it.
const P0_DOMAIN_TABLES = ['actors', 'accounts', 'source_docs', 'proposals', 'cites', 'signoffs', 'entries', 'lines'] as const;
const P1_DOMAIN_TABLES = ['extractions'] as const;
const P2_DOMAIN_TABLES = ['period_lock_events'] as const;
const P3_DOMAIN_TABLES = ['account_renames'] as const;
const P4_DOMAIN_TABLES = ['txn_packets', 'milestone_snapshots', 'accrual_reversal_links'] as const;
export const DOMAIN_TABLES = [...P0_DOMAIN_TABLES, ...P1_DOMAIN_TABLES, ...P2_DOMAIN_TABLES, ...P3_DOMAIN_TABLES, ...P4_DOMAIN_TABLES] as const;
export type DomainTable = (typeof DOMAIN_TABLES)[number];

/** Primary key columns per table, used to order rows when the journal is replayed and compared. */
export const PRIMARY_KEYS: Record<DomainTable, readonly string[]> = {
  actors: ['id'],
  accounts: ['id'],
  source_docs: ['id'],
  proposals: ['id'],
  cites: ['owner_ref', 'n'],
  signoffs: ['id'],
  entries: ['id'],
  lines: ['entry_id', 'line_no'],
  extractions: ['id'],
  period_lock_events: ['id'],
  account_renames: ['id'],
  txn_packets: ['id'],
  milestone_snapshots: ['id'],
  accrual_reversal_links: ['id'],
};

const P0_TABLES = `
CREATE TABLE journal(
  seq INTEGER PRIMARY KEY CHECK (seq >= 1),
  prev_hash BLOB NOT NULL CHECK (length(prev_hash) = 32),
  hash BLOB NOT NULL UNIQUE CHECK (length(hash) = 32),
  ts TEXT NOT NULL,
  actor_id INTEGER NOT NULL REFERENCES actors(id) DEFERRABLE INITIALLY DEFERRED,
  type TEXT NOT NULL,
  ref TEXT NOT NULL,
  payload TEXT NOT NULL,
  chain_ver INTEGER NOT NULL,
  hash_alg TEXT NOT NULL
) STRICT;

CREATE TABLE actors(
  id INTEGER PRIMARY KEY,
  handle TEXT NOT NULL UNIQUE,
  kind TEXT NOT NULL CHECK (kind IN ('human','agent','code')),
  display_name TEXT NOT NULL,
  pubkey BLOB CHECK (pubkey IS NULL OR (kind = 'human' AND length(pubkey) = 32)),
  journal_seq INTEGER NOT NULL REFERENCES journal(seq) DEFERRABLE INITIALLY DEFERRED
) STRICT;

CREATE TABLE accounts(
  id INTEGER PRIMARY KEY,
  number TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  class TEXT NOT NULL CHECK (class IN ('A','L','E','R','X')),
  normal TEXT NOT NULL CHECK (normal IN ('D','C')),
  journal_seq INTEGER NOT NULL REFERENCES journal(seq)
) STRICT;

CREATE TABLE source_docs(
  id INTEGER PRIMARY KEY,
  display_no TEXT NOT NULL UNIQUE,
  sha256 BLOB NOT NULL UNIQUE CHECK (length(sha256) = 32),
  bytes INTEGER NOT NULL CHECK (bytes >= 0),
  media_type TEXT NOT NULL,
  original_name TEXT NOT NULL,
  stored_path TEXT NOT NULL CHECK (stored_path LIKE 'sources/%' AND stored_path NOT LIKE '%..%' AND stored_path NOT LIKE '%\\%'),
  provenance TEXT NOT NULL CHECK (provenance IN ('client','firm','third_party','agent_derived')),
  received_at TEXT NOT NULL,
  received_by INTEGER NOT NULL REFERENCES actors(id),
  journal_seq INTEGER NOT NULL REFERENCES journal(seq)
) STRICT;

CREATE TABLE proposals(
  id INTEGER PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('entry')),
  payload TEXT NOT NULL,
  payload_sha BLOB NOT NULL CHECK (length(payload_sha) = 32),
  proposed_by INTEGER NOT NULL REFERENCES actors(id),
  journal_seq INTEGER NOT NULL REFERENCES journal(seq)
) STRICT;

CREATE TABLE cites(
  owner_ref TEXT NOT NULL,
  n INTEGER NOT NULL CHECK (n >= 1),
  source_doc_id INTEGER NOT NULL REFERENCES source_docs(id),
  page INTEGER CHECK (page IS NULL OR page >= 1),
  line INTEGER CHECK (line IS NULL OR line >= 1),
  quote TEXT,
  quote_checked INTEGER NOT NULL CHECK (quote_checked IN (0,1)),
  journal_seq INTEGER NOT NULL REFERENCES journal(seq),
  PRIMARY KEY (owner_ref, n)
) STRICT, WITHOUT ROWID;

CREATE TABLE signoffs(
  id INTEGER PRIMARY KEY,
  subject_ref TEXT NOT NULL,
  content_hash BLOB NOT NULL CHECK (length(content_hash) = 32),
  role TEXT NOT NULL CHECK (role IN ('preparer','reviewer','approver')),
  actor_id INTEGER NOT NULL REFERENCES actors(id),
  statement TEXT NOT NULL,
  head_hash BLOB NOT NULL CHECK (length(head_hash) = 32),
  signature BLOB CHECK (signature IS NULL OR length(signature) = 64),
  signed_at TEXT NOT NULL,
  signoff_ver INTEGER NOT NULL,
  hash_alg TEXT NOT NULL,
  sig_alg TEXT NOT NULL,
  journal_seq INTEGER NOT NULL REFERENCES journal(seq),
  UNIQUE (subject_ref, content_hash, role, actor_id)
) STRICT;

CREATE TABLE entries(
  id INTEGER PRIMARY KEY,
  number INTEGER NOT NULL UNIQUE,
  entry_date TEXT NOT NULL CHECK (entry_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  kind TEXT NOT NULL CHECK (kind IN ('book','adjusting','reversing','opening')),
  memo TEXT NOT NULL,
  debit_cents INTEGER NOT NULL CHECK (debit_cents > 0),
  credit_cents INTEGER NOT NULL,
  reverses_entry_id INTEGER UNIQUE REFERENCES entries(id),
  proposal_id INTEGER NOT NULL UNIQUE REFERENCES proposals(id),
  signoff_id INTEGER NOT NULL REFERENCES signoffs(id),
  posted_by INTEGER NOT NULL REFERENCES actors(id),
  journal_seq INTEGER NOT NULL REFERENCES journal(seq),
  CHECK (debit_cents = credit_cents)
) STRICT;

CREATE TABLE lines(
  entry_id INTEGER NOT NULL REFERENCES entries(id),
  line_no INTEGER NOT NULL CHECK (line_no >= 1),
  account_id INTEGER NOT NULL REFERENCES accounts(id),
  amount_cents INTEGER NOT NULL CHECK (amount_cents <> 0),
  memo TEXT,
  journal_seq INTEGER NOT NULL REFERENCES journal(seq),
  PRIMARY KEY (entry_id, line_no)
) STRICT, WITHOUT ROWID;

CREATE INDEX lines_by_account ON lines(account_id);
CREATE INDEX entries_by_date ON entries(entry_date);
CREATE INDEX signoffs_by_subject ON signoffs(subject_ref);

CREATE TRIGGER journal_linear BEFORE INSERT ON journal
WHEN NEW.seq IS NOT COALESCE((SELECT max(seq) FROM journal), 0) + 1
  OR NEW.prev_hash IS NOT COALESCE((SELECT hash FROM journal ORDER BY seq DESC LIMIT 1), zeroblob(32))
BEGIN SELECT RAISE(ABORT, 'journal: rows must extend the chain in order'); END;

CREATE TRIGGER signoffs_human_only BEFORE INSERT ON signoffs
WHEN (SELECT kind FROM actors WHERE id = NEW.actor_id) IS NOT 'human'
BEGIN SELECT RAISE(ABORT, 'only humans sign'); END;

CREATE TRIGGER entries_human_only BEFORE INSERT ON entries
WHEN (SELECT kind FROM actors WHERE id = NEW.posted_by) IS NOT 'human'
BEGIN SELECT RAISE(ABORT, 'only humans post entries'); END;
`;

function appendOnlyTriggers(table: string): string {
  return `
CREATE TRIGGER ${table}_no_update BEFORE UPDATE ON ${table} BEGIN SELECT RAISE(ABORT, 'append-only: ${table}'); END;
CREATE TRIGGER ${table}_no_delete BEFORE DELETE ON ${table} BEGIN SELECT RAISE(ABORT, 'append-only: ${table}'); END;`;
}

function sameTransactionTrigger(table: string): string {
  // A domain row may only be written right after the journal event that describes it.
  return `
CREATE TRIGGER ${table}_with_event BEFORE INSERT ON ${table}
WHEN NEW.journal_seq IS NOT (SELECT max(seq) FROM journal)
BEGIN SELECT RAISE(ABORT, '${table}: row must be written with its journal event'); END;`;
}

const P0_SQL =
  P0_TABLES +
  ['journal', ...P0_DOMAIN_TABLES].map(appendOnlyTriggers).join('') +
  P0_DOMAIN_TABLES.map(sameTransactionTrigger).join('') +
  '\n';

/**
 * P1: what an extractor read out of a source document. One row per extraction run: which
 * extractor and column profile, how many rows became proposals (and which ids), and the checks it
 * ran on its own output as canonical JSON. A later re-read is a new row, never an edit.
 * Like journal rows and sign-offs, each row names its format version and the hash algorithm of the
 * source bytes it read (source_hash), and all three sit inside the journal payload, so they are
 * covered by the chain hash. verify refuses identifiers it does not know.
 */
const P1_TABLES = `
CREATE TABLE extractions(
  id INTEGER PRIMARY KEY,
  source_doc_id INTEGER NOT NULL REFERENCES source_docs(id),
  extractor TEXT NOT NULL,
  profile TEXT NOT NULL,
  row_count INTEGER NOT NULL CHECK (row_count >= 0),
  first_proposal_id INTEGER REFERENCES proposals(id),
  last_proposal_id INTEGER REFERENCES proposals(id),
  checks TEXT NOT NULL,
  extraction_ver INTEGER NOT NULL,
  hash_alg TEXT NOT NULL,
  source_hash BLOB NOT NULL CHECK (length(source_hash) = 32),
  recorded_by INTEGER NOT NULL REFERENCES actors(id),
  journal_seq INTEGER NOT NULL REFERENCES journal(seq),
  CHECK ((first_proposal_id IS NULL) = (last_proposal_id IS NULL))
) STRICT;

CREATE INDEX extractions_by_source ON extractions(source_doc_id);
`;

const P1_SQL = P1_TABLES + P1_DOMAIN_TABLES.map(appendOnlyTriggers).join('') + P1_DOMAIN_TABLES.map(sameTransactionTrigger).join('') + '\n';

/**
 * Period / prior-year hard locks. Each close or reopen is an append-only row written with
 * its journal event, so verify can replay the lock history and refuse a books file whose
 * lock table was edited behind the journal's back.
 */
const P2_TABLES = `
CREATE TABLE period_lock_events(
  id INTEGER PRIMARY KEY,
  action TEXT NOT NULL CHECK (action IN ('close','reopen')),
  through_date TEXT NOT NULL,
  actor_id INTEGER NOT NULL REFERENCES actors(id),
  reason TEXT NOT NULL,
  recorded_at TEXT NOT NULL,
  journal_seq INTEGER NOT NULL REFERENCES journal(seq)
) STRICT;
`;

const P2_SQL = P2_TABLES + P2_DOMAIN_TABLES.map(appendOnlyTriggers).join('') + P2_DOMAIN_TABLES.map(sameTransactionTrigger).join('') + '\n';

/**
 * Append-only account display-name overrides. The original `accounts.name` row is never
 * edited; reports read the latest rename so a trial-balance import can keep the client's
 * own labels without rewriting history.
 */
const P3_TABLES = `
CREATE TABLE account_renames(
  id INTEGER PRIMARY KEY,
  account_id INTEGER NOT NULL REFERENCES accounts(id),
  previous_name TEXT NOT NULL,
  name TEXT NOT NULL,
  journal_seq INTEGER NOT NULL REFERENCES journal(seq)
) STRICT;
`;

const P3_SQL = P3_TABLES + P3_DOMAIN_TABLES.map(appendOnlyTriggers).join('') + P3_DOMAIN_TABLES.map(sameTransactionTrigger).join('') + '\n';

/**
 * Atomic transaction packets, year-end milestone snapshots, and auto-reversal links.
 * Each row is append-only and written with its journal event so verify can replay it.
 */
const P4_TABLES = `
CREATE TABLE txn_packets(
  id INTEGER PRIMARY KEY,
  packet_id TEXT NOT NULL UNIQUE,
  proposal_id INTEGER NOT NULL UNIQUE REFERENCES proposals(id),
  envelope TEXT NOT NULL,
  missing_support INTEGER NOT NULL CHECK (missing_support IN (0,1)),
  auto_reverse INTEGER NOT NULL CHECK (auto_reverse IN (0,1)),
  reverse_date TEXT,
  origin_module TEXT NOT NULL,
  journal_seq INTEGER NOT NULL REFERENCES journal(seq)
) STRICT;

CREATE TABLE milestone_snapshots(
  id INTEGER PRIMARY KEY,
  snapshot_id TEXT NOT NULL UNIQUE,
  through_date TEXT NOT NULL CHECK (through_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  trial_balance TEXT NOT NULL,
  retained_earnings_cents TEXT NOT NULL,
  net_income_cents TEXT NOT NULL,
  closing_proposal_id INTEGER REFERENCES proposals(id),
  actor_id INTEGER NOT NULL REFERENCES actors(id),
  recorded_at TEXT NOT NULL,
  journal_seq INTEGER NOT NULL REFERENCES journal(seq)
) STRICT;

CREATE TABLE accrual_reversal_links(
  id INTEGER PRIMARY KEY,
  original_proposal_id INTEGER NOT NULL UNIQUE REFERENCES proposals(id),
  reversal_proposal_id INTEGER NOT NULL UNIQUE REFERENCES proposals(id),
  reverse_date TEXT NOT NULL CHECK (reverse_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  journal_seq INTEGER NOT NULL REFERENCES journal(seq)
) STRICT;
`;

const P4_SQL = P4_TABLES + P4_DOMAIN_TABLES.map(appendOnlyTriggers).join('') + P4_DOMAIN_TABLES.map(sameTransactionTrigger).join('') + '\n';

/** Versioned SQLite schema migration applied once when opening or creating books. */
export interface Migration {
  readonly id: number;
  readonly name: string;
  readonly sql: string;
  readonly sha256: string;
}

function migration(id: number, name: string, sql: string): Migration {
  return { id, name, sql, sha256: toHex(sha256(sql)) };
}

// P5: composite index on journal(type, ref) so per-post proposal.superseded lookups stay O(log N)
// instead of full-scanning the journal table on every Books.post() call.
const P5_SQL = `
CREATE INDEX journal_by_type_ref ON journal(type, ref);
`;

export const MIGRATIONS: readonly Migration[] = [
  migration(1, 'p0-bookkeeping-core', P0_SQL),
  migration(2, 'p1-intake-extractions', P1_SQL),
  migration(3, 'p2-period-lock-events', P2_SQL),
  migration(4, 'p3-account-renames', P3_SQL),
  migration(5, 'p4-close-packets', P4_SQL),
  migration(6, 'p5-journal-type-ref-index', P5_SQL),
];

/**
 * Migrations from this id on are performance-only and are NOT applied when an existing books file is
 * opened, because applying them rewrites books.sqlite. New books get them at creation; existing books
 * get them only through the explicit backup-and-migrate step (`sa migrate-schema --backup-dir <dir>`).
 */
export const DEFERRED_FROM_MIGRATION = 6;

/** The migrations table is created before any migration runs and is append-only like the rest. */
export const BOOTSTRAP_SQL = `
CREATE TABLE IF NOT EXISTS migrations(
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  sha256 TEXT NOT NULL CHECK (length(sha256) = 64),
  applied_at TEXT NOT NULL
) STRICT;
CREATE TRIGGER IF NOT EXISTS migrations_no_update BEFORE UPDATE ON migrations BEGIN SELECT RAISE(ABORT, 'append-only: migrations'); END;
CREATE TRIGGER IF NOT EXISTS migrations_no_delete BEFORE DELETE ON migrations BEGIN SELECT RAISE(ABORT, 'append-only: migrations'); END;
`;
