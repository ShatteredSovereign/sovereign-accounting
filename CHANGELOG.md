# Changelog

## Unreleased (0.0.0, pre-alpha)

First code: the bookkeeping core (phase P0). Not published to npm.

Added
- Algorithm identifiers on every journal row (chain format version and hash algorithm) and every sign-off (format version, hash algorithm, signature algorithm). `verify` dispatches on them and refuses unknown identifiers.
- SQLite storage through Node's built-in `node:sqlite`; every table append-only, enforced by triggers; migrations recorded with their hashes.
- Hash-chained journal (sha-256 over the previous hash and RFC 8785 canonical JSON).
- `verify`: chain check, full journal replay compared row by row with the live tables, entry balance, approval and sign-off checks, trial balance total, foreign keys, source file hashes, a schema comparison (dropped or added triggers, columns and tables), a warning for stray files in sources/, and an optional externally kept head hash.
- Chart of accounts; journal entries in bigint cents that must balance; reversing entries.
- Source documents stored read-only by hash; citations with line and quote, quotes checked for CSV and text files.
- Proposals (any actor) versus posted entries (human only, after a human approver sign-off on the exact content).
- Sign-offs bound to a content hash and the chain head; optional ed25519 signatures; stale detection for signed trial balances.
- Trial balance and general ledger as data.
- `sa` command with a terminal-only signing step, and a seeded example business.

Fixed
- A write that failed after appending its journal row, when the caller caught the error inside `books.batch()`, could leave that journal row behind. Nested writes now run under a savepoint, so a failed write is undone on its own.

Known limits
- No intake, PDF or OCR reading, viewer, workbooks, binder or MCP server yet.
- Quotes in PDFs and images are not checked.
- A whole-file rewrite is caught only against a head hash kept elsewhere or by key-signed sign-offs.
- `verify` keeps its replay in memory (about 600 MB at 100,000 entries).
