# ADR 0007: Tax stops at work papers

Status: accepted, Dec 12, 2026

## Decision
sovereign-accounting will produce tax work papers: a tax-basis trial balance, book-to-tax adjustments, M-1/M-2 style schedules, and an organized binder for an accountant. It does not prepare returns, compute final liability, or file or e-file anything.

## Consequences
- No dependency on IRS schemas or a tax engine.
- Tax positions in generated papers are labelled "for accountant review".
- The binder can include tax schedules as inputs for the accountant, who signs.
- Computing tax would be a separate decision and a separate package.
