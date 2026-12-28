# Intake: bank and card CSVs, PDFs and receipt images

This is what `sa intake` does today (phase P1, first slice), how it reads a bank file, and where it stops.

## What happens to each file

1. **Walk.** A folder is walked in sorted order, including subfolders. Symbolic links are never followed, to files or folders. Hidden files and folders (names starting with a dot) are listed as skipped. The books file and the books' own `sources/` folder are skipped, so the books never take in evidence of themselves.
2. **Detect the type by its bytes.** PDF, PNG, JPEG, GIF, TIFF, WEBP and HEIC are recognised by their signature. A file is treated as CSV only if its bytes match none of those and its name ends in `.csv`. A PDF renamed to `.csv` is still a PDF. Anything else (Word, Excel, ZIP, plain text) is skipped with the reason. Empty files and files over 100 MiB are skipped before anything is copied.
3. **Hash and deduplicate.** The file is hashed with SHA-256. If the books already hold those exact bytes, under any name, nothing is stored and the item is reported as a duplicate of the existing source. A different file under a name already seen is stored and flagged as a possible revised copy; a person decides which counts.
4. **Store.** The bytes are copied to `sources/<2 hex>/<sha256>.<ext>`, re-hashed, and made read-only. A `source_docs` row records the hash, size, media type, original name (cleaned of path and control characters), provenance and who took it in. The original file is not moved or changed.
5. **Read a CSV** (bank or card exports only, below). The **stored copy** is read, never the original, so every citation points at exactly the bytes that were parsed.
6. **Propose.** With `--bank-account` and `--offset-account`, every transaction row becomes one proposed entry. Nothing is posted.
7. **Record the extraction.** An `extraction.recorded` journal event stores which extractor and layout were used, the row count, the proposal ids and the checks, plus its format version, hash algorithm and the hash of the source bytes it read, so `verify` can replay it and refuse anything it does not recognise.

Each file is one transaction: it is recorded with all of its proposals, or not at all. One bad file in a folder does not stop the others.

Credit-card statement PDFs (Chase Ink, Umpqua Visa, and similar two-date layouts) are read offline: the built-in PDF text extractor runs first, then local `pdftotext` if it is installed. Multi-line and blank-line-separated `TXN_ID` / date / description / amount blocks are stitched back into rows. Each line keeps `txn_date` and `post_date`, gets a deterministic `transaction_id` from the issuer id when one is printed, and is proposed like a CSV row. An explicit sign-convention line (Umpqua: negative = purchase; Chase-style: positive = charge) is honoured. Overlapping monthly or multi-year files are deduplicated by `(account, transaction_id)` (or a content hash when the issuer printed none); two rows with different issuer ids are never collapsed because the merchant and date look alike. `--tax-year YYYY` proposes only rows whose `txn_date` falls in that year and lists prior-year cutoff items, including prior-year checks that clear after 1 January. Receipt PDFs and images are still stored and citable; receipt OCR is a later slice. A PDF is treated as a card statement only when it names a card issuer or network and a statement, billing, charge, or balance marker, and it is not a Section 1256/brokerage statement, loan or amortization schedule, bill of sale, reimbursement schedule, payroll summary, or IRS/tax notice.

## Turning a bank row into a proposed entry

Every named bank or card layout is normalised to one sign convention: **positive is money into the account, negative is money out.** A deposit or a card payment is positive; a withdrawal or a card purchase is negative. Generic credit-card CSV and PDF feeds arrive in two real-world conventions: charges negative (payments positive) or charges positive (payments negative). Intake inspects payment and credit wording, a `type`/`action` column, and the majority sign of purchase rows, then posts a charge as a credit to the card liability and a payment as a debit. Pass `--card-sign charge-negative` or `--card-sign charge-positive` to override the guess. OFX and named card layouts keep their already-normalised signs. Each row then becomes:

| line | account | amount |
|---|---|---|
| 1 | the bank or card account (`--bank-account`) | the row's amount (debit if positive) |
| 2 | the offset account (`--offset-account`) | the opposite |

That one rule is right for both kinds of account: money into a checking account debits it, and a card purchase credits the card liability. The offset account is usually a suspense or "uncategorised" account. A person (or an agent, as a new proposal) re-codes it before approval; this slice does not categorise.

The entry's date is the transaction date when the file has one, otherwise the posting date. Both dates stay on the parsed row. The memo is the bank's description (control and direction-override characters removed), and the citation is the source and the line the record starts on. When the description appears byte for byte on that line, it is also the citation's quote, and the core checks it. Otherwise the citation has no quote. `sa proposals show N` prints the cited file's SHA-256 and line.

## Layouts

| Profile | Recognised by | Date | Amount |
|---|---|---|---|
| `chase-checking` | Details, Posting Date, Description, Amount, Type, Balance | Posting Date, M/D/Y | signed |
| `chase-card` | Transaction Date, Post Date, Description, Category, Type, Amount | Post Date, M/D/Y | signed (purchases negative) |
| `bofa-checking` | Date, Description, Amount, Running Bal. (after the summary block) | Date, M/D/Y | signed |
| `bofa-card` | Posted Date, Reference Number, Payee, Address, Amount | Posted Date, M/D/Y | signed |
| `wells-fargo` | no header: date, amount, `*`, check number, description | M/D/Y | signed |
| `capital-one-card` | Transaction Date, Posted Date, Card No., Description, Category, Debit, Credit | Posted Date | Debit = out, Credit = in |
| `capital-one-360` | Account Number, Transaction Description, Transaction Date, Transaction Type, Transaction Amount, Balance | M/D/YY | unsigned, with Debit / Credit type |
| `generic` | any header with a date column and an amount column, or money-out and money-in columns | inferred | signed, or out / in |
| brokerage / crypto | `trade_date` or `timestamp`, plus symbol/action/quantity or tx hash/asset/`usd_value` | inferred | cash `amount`, `net_amount`, `total`, `usd_value`, `fiat_value`, `net_cash_change_usd`, or `net_usd_cash_change` |
| 1099-B / 1099-DA | `sale_txn_id` and `date_sold`, plus `proceeds_box_1d` or `net_proceeds_box_1f` | `date_sold` | tax lots only; cash stays on the activity CSV |
| on-chain ledger | `onchain_action` plus `swap_principal_usdc`, `dex_lp_fee_usdc`, and `paymaster_gas_fee_usdc` | `date` | signed USDC after LP and gas fees |

The named layouts are modelled on the column headers these banks' exports are publicly documented or commonly reported to use. **They were built and tested against synthetic look-alike files, not real statements**, and banks change their exports without notice. When no named layout matches, the generic profile picks columns by common header names and every guess it made is printed and stored with the extraction. Force a layout with `--profile`.

1099-B and 1099-DA files are realization schedules. Intake reads every tax lot, records the extraction, and does not propose those proceeds to the cash account. Brokerage and exchange activity CSVs (`*_activity.csv`) remain the cash ledger. An on-chain ledger CSV is read from `onchain_action`: a buy, `SWAP_OUT`, or outbound transfer spends `swap_principal_usdc + dex_lp_fee_usdc + paymaster_gas_fee_usdc`; a sell or `SWAP_IN` receives `swap_principal_usdc - dex_lp_fee_usdc - paymaster_gas_fee_usdc`; an inbound USDC transfer credits `swap_principal_usdc`. Zero-USDC rows such as a BTC cold-storage transfer are skipped and listed.

What the reader handles: quoted fields with commas, doubled quotes and line breaks inside; a UTF-8 byte-order mark; CRLF, LF or lone CR line endings; UTF-16LE with a BOM; Windows-1252 exports; a trailing comma on every row (Chase); a summary block above the header (Bank of America); balance-only and blank lines. Amounts: `1,234.56`, `$1,234.56`, `-$45.00`, `$-45.00`, `(45.00)`, `45.00-`, `+12`, `12.5`. Everything becomes integer cents with string operations; no float touches an amount.

Dates: month/day/year, day/month/year and year-month-day, with two-digit years read as 20YY. Header names `date`, `txn_date`, `transaction_date`, `trans_date`, `post_date`, `posting_date`, `posted_date`, `trade_date`, `settlement_date`, and `timestamp` are accepted; an ISO timestamp keeps the calendar-day prefix. The order is decided for the whole file. If no date in the file has a day over 12, month/day/year is assumed and the assumption is reported; pass `--date-format dmy` for a non-US bank.

## What stops a file from producing proposals

The reader is strict about money. **If any row's date or amount cannot be read with certainty, the file produces no proposals at all**, and the report lists the lines. The file is still stored as evidence. A statement with a silently missing row is worse than none. Refused amounts include three decimals, European `1.234,56`, two signs, misplaced thousands separators, exponents, and look-alike or full-width digits.

A whole file is refused (stored, but not read) when it is not text (NUL bytes), its quoting is broken (a quote never closed, text after a closing quote), it has no recognisable header, a record has more than 100 fields or a field more than 10,000 characters, it is over 20 MiB, or it has more than about 50,000 rows. Split large files.

## Checks the extractor runs on its own output

- Totals in and out, and the date range.
- **Running balance**: when there is a balance column, every row must move it by exactly its amount, read oldest-first or newest-first. Breaks are listed by line.
- **Possible duplicates**: rows with the same date, amount and description are flagged, not dropped. Two coffees on one day are real. Cross-file overlap skips a repeated external id (`transaction_id`, `txn_id`, `fitid`, `id`, `reference_id`) on the same bank or card account; two rows with different ids stay even when date, merchant, and amount match. Without an external id, overlap uses a content hash plus occurrence index. A 1099-B or 1099-DA lot is identified by sale id plus acquired date, basis, proceeds, units, and line, so several lots that share one sale id are kept, and those lot ids never suppress the matching cash row on a Coinbase, Kraken, or Fidelity activity CSV.
- **Formula-looking text**: cells starting with `=`, `+`, `-` or `@` (other than plain numbers) are kept as plain text and flagged.
- Skipped lines (blank, summary, balance-only, zero amount) are listed with the reason.

## Spreadsheet safety

Every CSV this tool writes (today: `sa proposals list --csv`) goes through one writer that prefixes any cell a spreadsheet could run as a formula (starting with `=` `+` `-` `@`, a tab or a line break, even after spaces) with an apostrophe, the OWASP CSV-injection defence. Plain numbers such as `-12.50` stay numeric.

## Running it twice

Intake is safe to repeat. The same bytes are never stored twice and never produce proposals twice. A CSV first taken in without accounts is stored and read; running intake again with accounts proposes its entries once, citing the existing source.

## Known gaps

- No categorisation: every row goes to the offset account. Rules and agent suggestions come later.
- Layouts live in code. The design's human-approved mapping-profile table ([pipeline](pipeline.md) section 1.4) is not built yet; until then a person approves the reading by reviewing the proposals, and the generic profile states its guesses.
- No tie to a printed beginning or ending balance (the Bank of America summary block is skipped, not checked). Cross-file overlap is dropped by external `transaction_id` or by content hash plus occurrence after the first file has been proposed.
- Proposals cannot be withdrawn yet. A wrong proposal stays open; do not approve it.
- OFX, QFX, QIF and Excel files are not read by `sa intake`. Receipt PDFs and images are stored and citable, not OCR'd. Credit-card statement PDFs are read.
- No watch folder or `--move`; intake is run by hand.
