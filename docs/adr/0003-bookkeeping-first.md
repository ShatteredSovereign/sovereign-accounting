# ADR 0003: Build bookkeeping first

Status: accepted, Dec 12, 2026

## Context
An earlier draft started with a review-engagement binder. The ledger has to exist first; a binder is only as good as the books under it.

## Decision
P0 is a ledger and journal-entry core for a made-up small business: accounts, journal entries, integer-cents money, a hash-chained journal, a source-document table, human sign-offs, reports as data, a small CLI and tests. Intake, workbooks, the viewer and the binder come in later phases, each built on the same books file.

## Consequences
- The binder will be a projection of the books. It never holds numbers the ledger does not hold.
- Work-paper concepts (index, tickmarks, cross-references) are designed now so the P0 schema does not have to change, but their tables arrive in later migrations.
- The first pull request is small enough to review and play-test end to end.
