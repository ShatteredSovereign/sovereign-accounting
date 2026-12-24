# Architecture

`sovereign-accounting` is a local-first, zero-runtime-dependency double-entry bookkeeping core and CLI built on Node 24's native `node:sqlite` and `node:crypto`.

## Layer Boundaries

1. **Pure Core (`src/export/`, `src/core/{canonical,csv,errors,events,money,refs,signing,validate}.ts`)**
   - Deterministic, zero-I/O modules handling RFC 8785 canonical JSON, integer-cent bigint money arithmetic, reference parsing, Ed25519 sign-off verification, CSV/IIF injection defense, and bookkeeping-software exporters.
   - Never imports CLI modules, filesystem helpers, or `process.env`.

2. **Storage & Verification Engine (`src/core/{books,books-types,books-draft,books-queries,store,schema,journal,reports,subjects,source-docs,hash,verify,verify-tables}.ts`)**
   - Append-only SQLite hash-chain journal + read-only content-addressed `sources/` directory.
   - Every write validates input, appends a canonical journal event, and applies it to domain tables inside one SQLite transaction.
   - `verifyBooks()` replays the entire journal into an in-memory scratch database and compares every domain table row by row.

3. **Intake Layer (`src/intake/`)**
   - Classifies incoming files by magic bytes, deduplicates by SHA-256, parses bank/card CSV statements with named and generic profiles, and records proposed (never posted) entries.

4. **Bookkeeping Exports & Tax Handoff (`src/export/`)**
   - Pure exporters for QuickBooks Desktop (`.iif` `TRNS/SPL/ENDTRNS` + `ACCNT`), QuickBooks Online CSV (AJE/COA/TB), Xero CSV (Manual Journals + COA), Generic Balanced GL CSV (AJE/COA/TB), and versioned `TaxSummaryJson` (`schemaVersion: "1.0"`) with RFC 8785 + SHA-256 integrity seal.
   - Neutralizes spreadsheet formula injection (`=`, `+`, `-`, `@`, `\t`, `\r`) in text cells without altering signed numeric amounts, rejects unbalanced entries beyond penny tolerance, and blocks prototype-pollution keys.

5. **CLI & Feedback Shell (`src/cli/`, `src/feedback/`)**
   - Thin argument parsing, table/JSON formatting, manual-only `check-update`, interactive `feedback` drafting with secret/financial redaction, and `export` subcommand.
   - Outer layers depend on inner layers; inner layers never import CLI modules.
