# ADR 0011: Multi-book reporting and policy lenses

Status: accepted, Dec 20, 2026

## Context
One set of transactions has to answer more than one question. A historical-cost book, a mark-to-market view, cash and accrual reporting, book and tax figures, and a company's own internal or FP&A views all start from the same events but report different numbers. If each view were written into the ledger as its own entries, unrealized mark-to-market changes would mix with realized historical-cost results, and nobody could tell which number came from a fact and which from a rule.

## Decision
- **The journal stays the only source of truth.** The append-only, hash-chained double-entry journal (ADR 0005) records what happened. No book, lens or valuation writes to it or changes an existing entry. Corrections are still new reversing rows.
- **A book is a projection, not a second ledger.** A book is a deterministic function of the journal plus an explicit, versioned policy. The same journal and the same policy always give the same book, byte for byte, and `verify` can rebuild it.
- **Policy lenses are named and written down.** Built-in lenses cover historical cost versus mark-to-market, cash versus accrual, and book versus tax. Each states its rules: which entries it includes, when it recognises them, which valuation inputs it uses, and how it treats differences.
- **Historical cost is the default and is never altered.** A mark-to-market lens may add valuation adjustments inside its own book only. Unrealized gains and losses stay out of the historical-cost book until a realizing event in the journal puts them there.
- **Valuation inputs are evidence.** Any price, rate or estimate a lens uses is stored as an append-only, hashed, cited input with its source and date. A lens never fetches a live number while it runs.
- **Custom books are allowed.** A person can define their own book for internal corporate accounting, FP&A or analytics by composing lenses and rules. A custom book is labelled as custom, carries its policy version in every output, and cannot sign off or replace the books of record.
- **Differences are reconciled, not hidden.** Any two books over the same period can produce a reconciliation of what differs and which rule caused it. The tax lens is still bounded by ADR 0007: it feeds work papers for an accountant and does not compute a final liability.
- **Sign-off stays with people (ADR 0004).** A person signs a book for a given policy version and period. Agents may propose a policy or a valuation input but never approve one.

## Consequences
- Every reported figure in any book traces back through its policy version to journal rows and cited sources.
- Changing a policy creates a new policy version and a new projection. It never rewrites history, and old projections can still be reproduced.
- Mark-to-market noise cannot reach the historical-cost book of record.
- Costs: projections have to be deterministic and tested for it, valuation inputs need an intake path, and each lens adds surface to document and verify.
- Nothing in this ADR is built yet. The core today produces a single set of books. Policy storage, the first lenses and reconciliations are future slices, and each will get its own record where it departs from this one.
