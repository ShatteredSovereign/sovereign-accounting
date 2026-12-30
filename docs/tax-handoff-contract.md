# Tax handoff contract (`sovereign.tax-handoff.v1` + close packet)

Sovereign Accounting exports one JSON file, `tax-handoff.json`, for Sovereign Tax Prep. The schema version stays `sovereign.tax-handoff.v1`. Existing consumers that read the original v1 fields keep working. Closed-books workpapers travel in an additive `closePacket` object.

A synthetic sample is in [`docs/samples/tax-handoff-close-sample.json`](samples/tax-handoff-close-sample.json).

## Compatibility rules

- `schemaVersion` remains `"sovereign.tax-handoff.v1"`.
- Every original v1 field is still present: `tier`, `entity`, `taxYear`, `generatedAt`, `booksHeadHash`, `sixColumnTrialBalance`, `trialBalance`, `bookToTaxBridge`, `taxLineMappings`, `vendor1099Summary`, `carryforwardParity`, `sourceProvenance`, optional identity fields, and `integrity`.
- `closePacket` is optional on the type so an older file without it still verifies. Current exporters always write it.
- `integrity.payloadSha256` is the RFC 8785 SHA-256 of the contract with `integrity` removed. Adding `closePacket` changes the digest of a new export. An old file without `closePacket` still verifies against its own digest.
- Money in v1 string fields stays ungrouped decimal text (`"1234.56"`). Integer cents stay JSON numbers on the original trial-balance rows.
- Tax Prep must ignore unknown keys. Accounting may add more optional keys later without bumping `schemaVersion`.

## Original v1 fields (unchanged)

| Field | Meaning |
|---|---|
| `schemaVersion` | `"sovereign.tax-handoff.v1"` |
| `tier` | `personal`, `business`, or `firm` |
| `entity` | `{ name, entityType?, einLast4?, accountingMethod? }` |
| `taxYear` | Calendar year of the packet |
| `generatedAt` | ISO timestamp |
| `booksHeadHash` | Journal head hash of the books that produced the packet |
| `sixColumnTrialBalance` | Unadjusted / AJE / RJE / TJE / adjusted / tax columns |
| `trialBalance` | Compact tax-column rows (`accountCode`, `name`, `class`, debit/credit/balance cents) |
| `bookToTaxBridge` | Book net income and M-1/M-3 items |
| `taxLineMappings` | Account-to-tax-line tags; may be empty |
| `vendor1099Summary` | Vendor 1099 rollup. Current exporters fill this from the close register when a roster was imported |
| `carryforwardParity` | Year-to-year carryforward gate, or `null` |
| `sourceProvenance` | Source id, SHA-256, byte length, original name, media type |
| `entityType`, `legalName`, `taxIds`, `ein`, `address` | Copied from the entity profile when one exists |
| `integrity` | `{ algorithm: "rfc8785-sha256", payloadSha256 }` |

## `closePacket` (`sovereign.tax-handoff.close.v1`)

| Field | Meaning |
|---|---|
| `contract` | `"sovereign.tax-handoff.close.v1"` |
| `scheduleL.beginning` | Balance-sheet rows as of December 31 of the prior year. Debit-positive cents. |
| `scheduleL.ending` | Balance-sheet rows as of December 31 of `taxYear`. |
| `openingBalances` | Dollar amounts entered on the Opening Balances screen, if any |
| `priorYearTakeover` | `{ asOf, aaaCents, aepCents, stockBasisCents, debtBasisCents, notes }` or `null`. Cents are decimal integer strings. |
| `officerCompensation` | Tax-year activity on accounts whose names contain `officer` |
| `wages` | Tax-year activity on accounts whose names contain `wage` or `salar` |
| `nondeductibleExpenses` | Tax-year activity on accounts whose names contain `entertain`, `penalt`, or `nondeduct` |
| `distributions` | Tax-year activity on accounts whose names contain `distribution` or `draw` |
| `fixedAssets` | Register rows: id, name, cost, salvage, placed-in-service date, method, life, class, accumulated depreciation, disposal date, proceeds |
| `loans` | Register rows: id, name, beginning principal, rate in basis points, payment, liability/interest/cash accounts |
| `vendor1099` | `{ vendorId, vendorName, totalPaid, reportable1099, w9OnFile, form }` |
| `propertyClasses` | `{ proposalId, className }` tags from import or the Close Workpapers screen |
| `unparsedSources` | Files that were stored but not turned into cash proposals, including images, engagement letters, and parse failures |

`scheduleL` amounts use the same debit-positive convention as the books trial balance: assets are usually positive, liabilities and equity usually negative.

## What Tax Prep can rely on

- The packet is produced only from posted books plus the close-register sidecar. Opening the books file does not rewrite `books.sqlite`.
- Unparsed source files are listed. They are not omitted.
- 1099 thresholds follow the tax year already used by the books engine ($600 through 2025; $2,000 from 2026, with the existing MISC Box 10 exception in the core).
- Depreciation methods on the register are `straight-line`, `macrs-5yr`, `macrs-7yr`, `macrs-15yr`, `macrs-5yr-mq`, `macrs-7yr-mq`, `macrs-15yr-mq`, `macrs-27.5yr`, and `macrs-39yr`.

## What this packet does not do

- It does not prepare Form 1120-S, 1065, 1040, 7203, 8582, 8949, or 6781.
- It does not compute wash sales, FIFO lots, or shareholder basis. Those stay in Tax Prep.
- Keyword rollups for officer pay, wages, nondeductibles, and distributions follow account names. A CPA who uses different account names should recode before export.
- Receipt OCR is still not done. Images are stored, previewed, and listed in `unparsedSources`.
