# Security model: what the integrity checks prove, and what they do not

sovereign-accounting is tamper-evident, not tamper-proof. It makes changes visible to anyone who runs `sa verify`; it cannot stop someone with write access to the file from changing it. This page says exactly where that line is. Every claim below has a test in `test/tamper.test.ts`, `test/schema.test.ts` or `test/property.test.ts`.

## The mechanisms

1. **Append-only tables.** Database triggers refuse UPDATE and DELETE on every table, including the journal and the migration record. Corrections are new rows.
2. **Hash-chained journal.** Each journal row's hash covers the previous row's hash and the row's canonical JSON (RFC 8785), including the row's chain format version and hash algorithm. A trigger refuses a row that does not extend the chain in order.
3. **Replay.** `verify` replays the journal into an empty scratch database with the same code that wrote the live tables, and compares every table row by row. It also compares the schema (tables, indexes, triggers, columns) with the one that code creates.
4. **Rules.** Each entry must balance and be backed by a human approver sign-off whose content hash matches the proposal. Each sign-off must sit on the chain head it claims. The trial balance must net to zero. Foreign keys must hold.
5. **Content-bound sign-offs.** A sign-off stores the sha-256 of exactly what was signed. Signing refuses if the content changed between showing it and signing it.
6. **Optional ed25519 keys.** A person can register a public key; their sign-offs then carry a signature over the content hash and chain head, with the sign-off format version and algorithm identifiers included in the signed bytes. The private key never enters the books.
7. **Source files.** Stored read-only under a name derived from their hash; `verify` re-hashes each one and warns about any file in `sources/` that no source document refers to.
8. **External head.** `sa verify --head <hash>` checks that a head hash you kept somewhere else is still in the chain.

## Algorithm identifiers

Algorithms are identified per record so they can be upgraded later, e.g. to post-quantum signatures. Every journal row stores a chain format version (`chain_ver`, now 1) and a hash algorithm (`hash_alg`, now `sha256`). Every sign-off stores a sign-off format version (`signoff_ver`, now 1), the hash algorithm of its content hash (`hash_alg`, now `sha256`) and its signature algorithm (`sig_alg`: `ed25519`, or `none` when unsigned). `verify` reads these identifiers and picks the matching check. An identifier this version does not know is refused (`CHAIN_ALG_UNKNOWN`, `SIGNOFF_ALG_UNKNOWN`), never treated as the current algorithm. A sign-off whose `sig_alg` disagrees with whether it has a signature is refused too (`SIGNOFF_ALG_MISMATCH`). Every extraction record (P1) stores an extraction format version (`extraction_ver`, now 1), the hash algorithm (`hash_alg`, now `sha256`) and the hash of the exact source bytes it read (`source_hash`). All three are inside the journal payload, so the chain hash covers them. `verify` refuses unknown identifiers (`EXTRACTION_ALG_UNKNOWN`) and an extraction whose `source_hash` is not the hash of the source document it names (`EXTRACTION_SOURCE`). No new algorithms are implemented yet; a later version can add one and keep checking old records under the algorithm they name.

## Red-team results (someone drops the triggers and edits the file directly)

| Attack | Result |
|---|---|
| Edit a journal payload | Detected: `CHAIN_HASH` |
| Edit amounts in the lines table, keeping the entry balanced | Detected: `ROW_CHANGED` (replay mismatch) |
| Edit one side of an entry | Detected: `ROW_CHANGED`, `ENTRY_UNBALANCED`, `TB_NOT_ZERO` |
| Delete a line | Detected: `ROW_MISSING`, `ENTRY_LINES` |
| Delete a journal row from the middle | Detected: `CHAIN_GAP`, `CHAIN_LINK` |
| Swap two journal rows | Detected: `CHAIN_LINK` |
| Insert a forged sign-off and posting behind the journal | Detected: `ROW_NOT_IN_JOURNAL`, `SIGNOFF_HEAD` |
| Append a correctly hashed journal row with a sign-off by an agent | Detected: `SIGNOFF_NOT_HUMAN`, `REPLAY_FAILED` |
| Write a float (`1000.00`) into a payload amount | Detected: `PAYLOAD_NOT_CANONICAL`, `CHAIN_HASH` |
| Corrupt a payload so it is not JSON | Detected: `PAYLOAD_NOT_JSON` |
| Change a proposal after it was signed | Detected: `SIGNOFF_INVALID`, `ENTRY_NOT_APPROVED` |
| Drop an append-only trigger, add a trigger, add a column or add a table | Detected: `SCHEMA_CHANGED` (dropping triggers, editing, then recreating them exactly leaves no trace beyond the row checks above) |
| Add an unknown file under `sources/` | Reported as a warning: `SOURCE_UNREFERENCED` |
| Replace or delete a stored source file | Detected: `SOURCE_CHANGED`, `SOURCE_MISSING` |
| Point a stored path outside the books folder | Refused and reported: `SOURCE_PATH`; the path is never followed |
| Zero out a key signature | Detected: `SIGNATURE_INVALID` |
| Change any single character of any journal field, flip any bit of any stored hash, delete any journal row but the newest, or delete any domain row | Detected in every generated case (property tests) |
| Change a journal row's hash algorithm or chain format to one this version does not know | Detected: `CHAIN_ALG_UNKNOWN` |
| Change a sign-off's algorithm identifiers to unknown values, or make them contradict the signature | Detected: `SIGNOFF_ALG_UNKNOWN` or `SIGNOFF_ALG_MISMATCH`, `ROW_CHANGED` |
| Change the recorded migration hash | The file refuses to open |
| Edit or delete an extraction record behind the journal | Detected: `ROW_CHANGED`, `ROW_MISSING` |
| Insert an extraction row without its journal event | Refused by the database |
| Change an extraction's format or algorithm identifiers, or point its source hash at other bytes | Detected: `EXTRACTION_ALG_UNKNOWN` or `EXTRACTION_SOURCE`, `ROW_CHANGED` |
| Rewrite the journal and recompute every hash so an extraction claims an unknown format | Detected: `EXTRACTION_ALG_UNKNOWN` |
| Drop or add a trigger, column or index on the `extractions` table | Detected: `SCHEMA_CHANGED` |
| **Rewrite history and recompute every hash** | **Not detected by `verify` alone.** Detected by `verify --head` with a head kept elsewhere (`HEAD_NOT_FOUND`), and by key-signed sign-offs (`SIGNATURE_INVALID`) when the attacker does not hold the key |
| **Delete the newest rows (truncate the tail)** | **Not detected by `verify` alone.** Detected by `verify --head` |

Input-side checks that hold: amounts must be bigint cents or strictly formatted decimal text (no floats, exponents, separators, Unicode or full-width digits); entry files refuse JSON numbers; account numbers and handles are ASCII only, so look-alike characters are refused; free text refuses control characters and bidirectional overrides; dates must be real calendar dates; balances are summed in bigint, so totals above 2^53 cents stay exact.

## Intake red-team results (test/intake-redteam.test.ts)

| Attempt | Result |
|---|---|
| A symbolic link to a file or folder outside the drop folder | Never followed; listed as skipped |
| A file name with `..`, backslashes, line breaks or a right-to-left override | Stored under its hash only; the recorded name and the report replace path and control characters |
| Taking in the books' own `sources/` folder or the books file | Skipped with the reason |
| A PDF named `.csv`, or CSV text named `.pdf` | Classified by bytes: stored as a PDF, or skipped as unsupported |
| The same file twice, under any name, or the same folder many times | One source, one set of proposals |
| Two handles taking in the same file one after the other | One source, one set of proposals |
| Malformed CSV: a quote never closed, text after a quote, 150 fields, no header, NUL bytes | Stored as evidence, not read, reason given; no proposals |
| One unreadable amount or date in an otherwise good file | No proposals from the file; the lines are listed |
| Amounts with three decimals, European separators, two signs, exponents, full-width or Arabic-Indic digits, zero-width spaces | Refused |
| ReDoS-shaped amounts (50,000 commas, 100,000 digits, 10,000 nested parentheses) and a 5-million-character field | Refused in milliseconds; the reader is one linear pass |
| A file over 100 MiB; a CSV over 20 MiB or 50,000 rows | Refused before copying; stored but not parsed |
| `=HYPERLINK(...)`, `@SUM(...)`, `+cmd|...` in a description | Kept as plain memo text and flagged; `proposals list --csv` prefixes them with an apostrophe |
| Prompt-injection / instruction-override text in a description in a description | Stays memo text; intake can only propose, never sign or post |

Still possible: a well-formed but wrong statement (made-up rows that tie) is read as written; intake proves which bytes were read, not that the bank produced them. A person reviews the proposals.

## Honest limits

- **Whole-file rewrite.** Anyone who can write the file can rebuild a consistent history. Keep the head hash somewhere you control (the CLI prints it after `sa verify`) and check it later with `--head`. Later phases write the head into every sign-off and export manifest.
- **Identity is not authenticated.** The core trusts the actor name it is given. Code that can call the library can register a new human actor and sign as them; the human-only rule separates registered agents from registered humans, it does not prove who is at the keyboard. `sa sign` requires a person to type a confirmation in a terminal, which stops scripts and most agents, but an agent with a shell inside a person's open terminal could still type it. Key signing with a key the agent cannot read closes most of that gap.
- **The migration record's timestamp** (`applied_at`) is not covered by replay; the migration's hash is checked every time the file opens.
- **Quotes in PDFs and images are not checked yet.** They are recorded with `quoteChecked: false` until text extraction arrives in a later slice of P1. A bank-CSV citation carries a checked quote only when the description is verbatim on the cited line.
- **Disk encryption and backups** are the user's job. Back up `books.sqlite` and `sources/` together.
- **No independent security review** has been done.

## Reporting a problem

See [SECURITY.md](../SECURITY.md).
