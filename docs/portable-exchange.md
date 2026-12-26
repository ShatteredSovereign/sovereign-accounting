# Sovereign Portable Exchange v1.0

Version-invariant client-to-CPA handoff. A client on an old perpetual snapshot (no subscription)
can send books to a CPA on the newest release, and import the CPA's adjusting journal entries
(AJEs) and Prior-Year Hard Lock back, without either side being forced to upgrade its file.

## Format

Every file is a JSON envelope with `format: "sovereign-portable-exchange"`.

- `schemaMajor` is `1` and stays `1` for every v1.x release. Any other major version is refused
  with a compatibility message.
- `schemaMinor` only grows and only adds optional fields. A reader accepts any non-negative
  `schemaMinor` when `schemaMajor` is `1`, and keeps unknown additive fields and `extensions`
  untouched so they survive a round trip.
- `kind` is `client-books-handoff` or `cpa-aje-return`.
- `integritySha256` is the SHA-256 of the canonical JSON (RFC 8785 key order) of the envelope
  without that field. Any change in transit is detected and the file is refused.
- `core` holds accounts, balanced journal entries, a trial balance snapshot that must tie to those
  entries, and an optional `priorYearLock` (`lockedThroughDate`, `lockedBy`, `reason`).
- Money is a canonical decimal string of integer cents. Debits are positive, credits negative.

## Rules

- `exportCpaAjeReturn` always writes `schemaMinor: 0` and marks every entry `source: "cpa-aje"`,
  so the oldest v1 client can read it.
- Importing a CPA return is idempotent: an AJE whose id and content were already imported is
  skipped; the same id with different content is refused.
- A Prior-Year Hard Lock never moves backwards. AJEs dated inside the locked period are reported
  as warnings.
- `__proto__`, `constructor` and `prototype` keys are stripped and reported in
  `compatibilityWarnings`.
- Importing never posts anything. The CLI returns the AJEs for a person to review and propose,
  because posting still needs a human sign-off.

## CLI

```
sa exchange export-handoff --out handoff.json [--year YYYY] [--date YYYY-MM-DD]
sa exchange import-handoff handoff.json [--out normalized.json] [--json]
sa exchange export-aje ajes.json --out aje-return.json
sa exchange import-aje aje-return.json [--file existing.json] [--client client-handoff.json] [--out result.json]
```

`ajes.json` is `{ "entityName", "accounts", "adjustingEntries", "priorYearLock"? }`.

## Library

```ts
import { exportClientBooksHandoff, importClientBooksHandoff, exportCpaAjeReturn, importCpaAjeReturn } from 'sovereign-accounting/exchange';
```

## Limits

- Files larger than 64 Mi characters or nested deeper than 64 levels are refused.
- The integrity hash detects accidental change and tampering in transit, but it is not a
  signature: anyone can recompute it. Use the signing module when sender identity matters.
- The exchange works on portable JSON. It does not merge AJEs into the SQLite books by itself.
