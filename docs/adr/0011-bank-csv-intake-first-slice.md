# ADR 0011: Bank CSV intake, first slice

Status: proposed (P1 build, Dec 12, 2026). Refines ADR 0009 for the first intake slice.

## Context
ADR 0009 and pipeline section 1.4 describe the full intake path, including a mapping profile that a person approves once per bank layout and that is stored as an append-only row. The first slice has to turn real-world bank exports into proposals safely without that review table, a viewer or an MCP server.

## Decision
1. **Layouts are code, for now.** Named profiles for Chase, Bank of America, Wells Fargo and Capital One, plus a generic profile picked from header names. The generic profile writes down every guess (which column is the amount, which way its sign points, an assumed date order), and the guesses are stored with the extraction and printed in the report. The human-approved mapping-profile table comes with the review queue.
2. **One sign convention.** Every profile normalises to positive = money into the account. A row becomes the bank or card account for the amount against an offset account for the opposite, which is correct for an asset (bank) and a liability (card) alike.
3. **Offset account chosen by the person.** Intake proposes against the account the person names (normally suspense). It does not categorise. Re-coding is a new proposal or a person's edit before approval.
4. **All or nothing per file.** One unreadable date or amount and the file produces no proposals. Summary, blank, balance-only and zero lines are skipped and listed.
5. **Read the stored copy.** The extractor parses the read-only copy in `sources/`, inside the same transaction that records it, so a citation always points at the exact bytes parsed.
6. **Record the extraction as a journal event.** Migration 2 adds an append-only `extractions` table (extractor id, profile, row count, proposal range, checks as canonical JSON). Like journal rows and sign-offs, each record names its format version and hash algorithm and carries the hash of the source bytes it read, all inside the hashed payload, and `verify` refuses identifiers it does not know. `verify` replays it like every other table, and its schema check covers the table, its triggers and its index. A file already extracted is not extracted again; a file stored without accounts can be extracted later.
7. **Quote only when verbatim.** The description is the citation's quote only when it appears byte for byte on the record's first line of a UTF-8 file without lone CR line endings, which is exactly what the core's quote check reads.
8. **Formula injection is handled at export.** Memos keep the bank's text; the one CSV writer neutralises formula-looking cells, and the extractor flags them.

## Consequences
- A reviewer sees and approves the reading through the proposals themselves; a bad generic guess shows up as wrong signs on the first rows, and the report says to check.
- Banks that change their export break detection loudly (no profile matches, or rows fail), not silently.
- Still to build in P1: mapping-profile approval rows, statement period and overlap checks, printed-total ties, withdrawing proposals, categorisation suggestions, OFX/QFX.
