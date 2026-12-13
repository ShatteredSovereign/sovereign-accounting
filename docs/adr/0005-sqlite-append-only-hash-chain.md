# ADR 0005: SQLite storage, append-only, hash-chained journal

Status: accepted, Dec 12, 2026. Supersedes the plain-file event log in an earlier draft.

## Context
The books need a single file that is easy to back up, safe under concurrent use and checkable by anyone. The core must have zero runtime dependencies.

## Decision
- One SQLite file per set of books (`books.sqlite`), opened with Node's built-in `node:sqlite`. No npm package for the database.
- Every table is append-only. BEFORE UPDATE and BEFORE DELETE triggers abort. Corrections are new rows (a reversing entry), never edits.
- The `journal` table is a hash chain. Each row holds the previous row's hash, its own hash (sha-256 over the previous hash and the canonical JSON of the row, RFC 8785), the actor, a type, a reference and a payload. Every domain row carries the journal sequence number that created it.
- `verify()` rechecks every link, replays the whole journal into a scratch database with the same code that wrote the live tables, and compares every table row by row.
- Money is INTEGER cents, signed (debit positive, credit negative). The API uses bigint.
- Source files stay on disk, content-addressed and read-only. The database stores their hash and a relative path.
- WAL mode, `foreign_keys=ON`, `synchronous=FULL`, and `BEGIN IMMEDIATE` for writes so there is one writer at a time.
- Migrations are append-only too: each is recorded with its hash, and a mismatch refuses to open.

## Notes (checked Dec 12, 2026)
- Node docs: `node:sqlite` is "Stability: 1.2 - Release candidate" since v25.7.0, and not behind a flag since v22.13/v23.4. Engines are set to `>=24`.
- Electron 43.9.x bundles Node 24.23.0, so desktop applications can run the core if they expose `node:sqlite`.

## Consequences
- Honest limit: triggers and a hash chain make tampering visible. They do not stop someone who rewrites the whole file and recomputes every hash. The defence is a head hash kept somewhere else (`sa verify --head`) and key-signed sign-offs. Tested in test/tamper.test.ts.
- If `node:sqlite` changes before it is stable, storage is one module (`src/core/store.ts`). A fallback to `better-sqlite3` (MIT) would live outside the zero-dependency core.
