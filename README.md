# sovereign-accounting

[![CI](https://github.com/ShatteredSovereign/sovereign-accounting/actions/workflows/ci.yml/badge.svg)](https://github.com/ShatteredSovereign/sovereign-accounting/actions/workflows/ci.yml)
[![License: Source-Available](https://img.shields.io/badge/license-Source--Available-blue.svg)](LICENSE)
[![Node 24+](https://img.shields.io/badge/node-24%2B-339933.svg)](https://nodejs.org/)
[![Runtime dependencies: 0](https://img.shields.io/badge/runtime%20dependencies-0-brightgreen.svg)](package.json)
[![Status: 0.2.0](https://img.shields.io/badge/status-0.2.0-orange.svg)](#limits)

![A quarter of synthetic books: intake, proposals, refusals, sign-off, trial balance, reconciliation, verify and a tamper check](docs/demo.gif)

*One real run on 100% made-up data (a shop that does not exist). Read the full output in the [synthetic walkthrough](docs/demo/2026-12-21-synthetic-walkthrough.md).*

**Status: 0.2.0. The bookkeeping core and a first slice of intake (bank and card CSVs, PDFs and receipt images) exist. Do not use it for real books yet.**

A source-available, local-first double-entry bookkeeping CLI and library for Node.js, built on one rule: **agents propose, code checks, and only people sign off.**

An agent (or a person) proposes a journal entry and cites the document it came from. Code refuses anything that does not balance to the cent, cites nothing, or quotes a line that is not in the cited file. A person reviews the exact content, signs it, and posts it. Every fact is written to an append-only journal where each row's hash covers the row before it, so `sa verify` shows if anything was edited, deleted or slipped in afterwards.

## Part of Infinite Systems

This repository is the source-available core of a desktop-first accounting module. AI features use **BYOK AI**: you bring your own key.

- [Desktop product](https://infinitesystems.org/products/accounting)
- [Live interactive browser sandbox](https://infinitesystems.org/demo/accounting) (no signup required)
- [Full CPA workflow sandbox](https://infinitesystems.org/demo/cpa-workflow)
- [Scale x Module pricing](https://infinitesystems.org/pricing)
- [Companion open-source packages](https://infinitesystems.org/open-source)

## Why local-first, double-entry, zero-SaaS

- **Local-first.** Your books are one SQLite file and a `sources/` folder on your own disk. No account, no server, no telemetry. Back up those two things together and you have everything.
- **Double-entry.** Every entry is in whole cents and must balance to the cent. A mistake is fixed with a reversing entry, never an edit, so the history stays readable and checkable.
- **Zero SaaS.** Source-available (Infinite Systems Commercial License), no hosted product, no subscription, zero runtime dependencies (just Node's built-in `node:sqlite` and `node:crypto`). Agents can draft and cite. They cannot sign. A person does that, in a terminal.

## What works today (P0)

- A chart of accounts, and journal entries in whole cents that must balance.
- Source documents: files are copied into `sources/` read-only, named by their sha-256, and entries cite them by id (`S-0001`), line and quote. Quotes are checked for CSV and text files.
- Proposals versus posted entries: anyone can propose; only a person can sign and post.
- Sign-offs tied to the sha-256 of exactly what was signed, with an optional ed25519 key per person.
- An append-only, hash-chained journal in one SQLite file, and `verify`, which checks the chain, replays the whole journal and compares every table, re-checks every rule and re-hashes every source file.
- Trial balance and general ledger, as data or as plain-text tables.
- Reversing entries for corrections (nothing is ever edited).
- The `sa` command and a made-up example business to explore.
- Zero runtime dependencies. It uses Node's built-in `node:sqlite` and `node:crypto`.
- Optional Multi-Seat Firm Server login can turn on offline TOTP 2-step verification, print 8 single-use recovery codes, and let a Partner reset a locked staff seat locally. No cloud account is required.

## What works today (P1, first slice: intake)

- `sa intake <file or folder>`: each PDF, image and CSV is hashed, stored read-only in `sources/` and recorded as a source document. Exact duplicates (same bytes, any name) are skipped; the same name with different bytes is flagged as a possible revision. Symbolic links are never followed.
- Bank and card CSVs from Chase, Bank of America, Wells Fargo and Capital One, plus a generic reader for other banks, brokerage exports, crypto CSVs, on-chain wallet/DEX ledgers, and 1099-B / 1099-DA realization feeds. Alternate date headers such as `txn_date` and ISO `timestamp` are accepted, as are cash columns `net_cash_change_usd` and `net_usd_cash_change`. Activity CSV rows become **proposed** cash entries (the bank or card account against an offset account you choose, usually suspense), citing the file and line. 1099-B / 1099-DA lots are read and stored, and they do not propose cash or hide the matching activity-CSV sale. Nothing is posted until a person signs and posts it.
- Multi-page credit-card PDF statements (Chase Ink, Umpqua Visa, and similar layouts) are read offline, including `pdftotext` output that puts `TXN_ID`, date, description, and amount on separate lines. Each row keeps transaction date, post date, and issuer id (`VIS-*`, `CI25-*`, `CIPAY-*`). Overlapping statements are deduplicated by that id on the same account, or by content hash plus occurrence when the issuer printed none. `--tax-year` splits a Nov–Dec–Jan statement by `txn_date`. Generic card feeds detect whether charges are negative or positive; an explicit statement sign-convention line wins, and `--card-sign` overrides that guess. Loan, bill-of-sale, Section 1256, reimbursement, and IRS notice PDFs are stored as sources and are never posted as card charges.
- The reader runs its own checks: running balance, totals, possible duplicate rows, formula-looking text. One unreadable amount or date and the file proposes nothing.
- `sa proposals list` (with `--csv` for a spreadsheet-safe export) and `sa proposals show N`, which prints each citation's file hash and line.
- Receipt PDFs and images are stored and citable. Receipt OCR is not done yet.

Details and limits: [docs/intake.md](docs/intake.md).

## Close workpapers and tax handoff

- The Transactions screen can take in a whole client packet at once. Every file is stored. A file that cannot be parsed is shown in Intake Results and is never dropped.
- Close Workpapers (`sa ui` → Close Workpapers) uses ordinary dollar inputs for opening balances, prior-year takeover facts, cutoff review, fixed assets and dispositions, loans, 1099 vendor summaries, and property or class tags. Those worksheets live beside the books file. Opening existing books does not rewrite `books.sqlite`.
- Tax handoff stays `sovereign.tax-handoff.v1` and adds an optional `closePacket` for Tax Prep. See [docs/tax-handoff-contract.md](docs/tax-handoff-contract.md) and the synthetic sample [docs/samples/tax-handoff-close-sample.json](docs/samples/tax-handoff-close-sample.json).
- Receipt OCR is still not done. Invoice, payroll, loan, and prior-return PDFs and images are stored and previewed; the CPA enters the amounts on Close Workpapers.

## Year-end close and CPA exceptions

- `sa close-year --through YYYY-MM-DD --as <human> --reason "..."` plans a balanced close for any fiscal date, proposes the closing entry, and after a human signs and posts it, records a milestone snapshot and locks the period. Nothing rolls forward automatically on January 1.
- `sa close-exceptions` lists unclosed prior years, late backdated entries, soft-close overrides, reopenings, and post-filing drift.
- The Period Close screen (`sa ui` → Period Close) runs that exception report automatically, adds unresolved forensic and rounding findings through the selected through-date, and lets a CPA lock or reopen any period with a reason memo. Nothing closes on its own on January 1.
- Accrual entries may set `autoReverse: true` so the reversing proposal is staged for the next period.

## What does not exist yet

No receipt OCR, QuickBooks PDF reports, or image text. Credit-card statement PDFs are read. Source documents can be previewed in the UI. Wash-sale lot accounting and IRS form preparation stay outside this package.

> **Source-Available for public code audit, math verification, and non-commercial evaluation.** This repository is part of Sovereign Suite, which is commercial software, not a free MIT npm package. For production or commercial use, get the official Sovereign Suite desktop installer and a license at https://infinitesystems.org.

## Quickstart: run the synthetic demo

A whole quarter for a made-up shop, driven through the real `sa` command: take in two statements, propose 69 cited entries, see the checks refuse bad ones, sign and post as the owner, print the trial balance, reconcile to both statements, verify, and tamper with a copy to watch `verify` fail. It takes about 25 seconds and uses only synthetic data.

```sh
git clone https://github.com/ShatteredSovereign/sovereign-accounting.git
cd sovereign-accounting
npm ci
npm run build
node examples/synthetic-small-business/run.mjs
```

Needs Node.js 24+ and Python 3 (only for the pseudo-terminal that stands in for a person typing the sign-off; Unix, macOS and Linux). The captured output, with the trial balance, profit and loss and reconciliation, is in [docs/demo/2026-12-21-synthetic-walkthrough.md](docs/demo/2026-12-21-synthetic-walkthrough.md). The data and the scripts are in [examples/synthetic-small-business](examples/synthetic-small-business/).

## Install and explore by hand

You need [Node.js](https://nodejs.org/) 24 or newer (an ES module package, and it needs the built-in `node:sqlite` module so the core stays at zero runtime dependencies) and git. Build from this source checkout and install the packed tarball:

```sh
git clone https://github.com/ShatteredSovereign/sovereign-accounting.git
cd sovereign-accounting
npm ci
npm pack
cd ..
mkdir my-books
cd my-books
npm init -y
npm install ../sovereign-accounting/sovereign-accounting-0.2.0.tgz
npx sa --help
```

### Explore the example business

```sh
npx sa example widget-co
cd widget-co
npx sa status
npx sa proposals
```

`example` builds "Example Widget Co. (SYNTHETIC)": twelve made-up bank statements, about a hundred entries that a bookkeeping agent proposed and the owner (`pat`) approved and posted, and two December proposals still waiting for a person. Look at one:

```sh
npx sa show proposal:101
```

Sign it as the owner. The command shows the entry and its content hash and asks you to type the first 8 characters of the hash. This has to be typed in a terminal; scripts and agents are refused.

```sh
npx sa sign proposal:101 --as pat --role approver --statement "Matches the December bank statement"
npx sa post 101 --as pat
```

Now try the same as the agent. It is refused:

```sh
npx sa sign proposal:102 --as ledger-agent --role approver --statement "looks fine"
```

Reports and the integrity check:

```sh
npx sa tb
npx sa gl --account 1000 --from 2025-12-01
npx sa verify
```

`verify` prints the journal's head hash. Keep a copy of it somewhere else. Later, `npx sa verify --head <that hash>` proves the history up to that point was not rewritten.

### Windows installer (Clean Alpha)

A self-contained Windows setup file is built from `installer/windows/`. Double-click `Sovereign-Suite-Setup-<version>.exe` for the version you downloaded. It installs for the current user only. Then open Sovereign Suite from the desktop. On Windows 10/11 the launcher opens a dedicated Edge or Chrome app window (no tabs or URL bar) at 1360×860, and uses the default browser only when neither is installed. If Windows says it protected your PC, click More info, then Run anyway. See `installer/windows/START-HERE.txt`.

### Start your own books

Make a new folder inside `my-books` (where the package is installed, so `npx sa` finds it) and run these there. Every command uses `./books.sqlite` unless you pass `--books <file>`. The example below cites a bank statement saved as `statement.csv`; to follow along exactly, save this as `statement.csv` first:

```
date,description,amount
2026-01-03,Rent January,-1800.00
```

```sh
npx sa init --name "My Business"
npx sa actor add me --kind human --name "Your Name"
npx sa actor add helper --kind agent --name "My assistant"
npx sa account add 1000 Checking --class A --as me
npx sa account add 6100 Rent --class X --as me
npx sa source add statement.csv --as me
```

Account classes: `A` asset, `L` liability, `E` equity, `R` revenue, `X` expense. Write an entry as a JSON file, here `rent.json`:

```json
{
  "date": "2026-01-03",
  "memo": "January rent",
  "lines": [
    { "account": "6100", "debit": "1800.00" },
    { "account": "1000", "credit": "1800.00" }
  ],
  "cites": [{ "source": "S-0001", "line": 2, "quote": "Rent" }]
}
```

Amounts are text with at most two decimals. JSON numbers are refused, because `JSON.parse` turns them into binary floats before anything can check them. `line` and `quote` are optional; when given for a CSV or text file, the quote must appear on that line. Optional fields: `kind` (`book`, `adjusting`, `opening`), a `memo` on each line, and `page` on a citation.

```sh
npx sa propose rent.json --as helper
npx sa sign proposal:1 --as me --role approver --statement "Checked against the statement"
npx sa post 1 --as me
npx sa tb
```

To correct a posted entry, reverse it and post a new one: `npx sa reverse 1 --date 2026-01-31 --as me` proposes an entry that undoes it exactly.

### Take in a bank statement and receipts

Keep going in the same folder. Make a folder called `drop` and save this as `drop/chase-jan.csv`. It is a made-up statement in the layout Chase uses for checking accounts:

```
Details,Posting Date,Description,Amount,Type,Balance,Check or Slip #
DEBIT,01/15/2026,"EXAMPLE COFFEE ROASTERS #12",-4.50,DEBIT_CARD,5195.50,,
CREDIT,01/10/2026,ACH DEPOSIT EXAMPLE CLIENT LLC,2500.00,ACH_CREDIT,5200.00,,
DEBIT,01/05/2026,"OFFICE SUPPLIES, INC.",-100.00,DEBIT_CARD,2700.00,,
```

Put a receipt next to it if you have one (a PDF, JPEG or PNG). Add a suspense account for rows that still need an account, then take in the whole folder:

```sh
npx sa account add 9999 Suspense --class A --as me
npx sa intake drop --as helper --bank-account 1000 --offset-account 9999
```

The report lists each file. The CSV is recognised as Chase checking, its running balance is checked, and its three rows become proposals; a receipt is stored as a source you can cite. Run the same command again and every file is reported as a duplicate: nothing is stored or proposed twice.

```sh
npx sa proposals list
npx sa proposals show 2
npx sa proposals list --csv > review.csv
```

`proposals show` prints the entry, the line of the CSV it came from and that file's SHA-256. Each proposal debits or credits Checking against Suspense; a person re-codes and approves it (`sa sign`, then `sa post`) as above. `review.csv` opens in a spreadsheet with any formula-looking text neutralised.

Other layouts: `chase-card`, `bofa-checking`, `bofa-card`, `wells-fargo`, `capital-one-card`, `capital-one-360`, and `generic` for any file with a date column and an amount (or money-out and money-in) column. A card account works the same way with a liability account (`--class L`) as `--bank-account`. See [docs/intake.md](docs/intake.md).

## Commands

```
init --name NAME          example FOLDER          status
actor add HANDLE --kind human|agent|code --name NAME [--public-key FILE]      actors
account add NUMBER NAME --class A|L|E|R|X [--normal D|C] --as HANDLE          accounts
source add FILE --as HANDLE [--provenance client|firm|third_party|agent_derived]  sources
intake FILE|FOLDER --as HANDLE [--bank-account N --offset-account N] [--profile ID] [--date-format mdy|dmy|ymd] [--provenance P]
propose FILE --as HANDLE  proposals list [--all|--posted] [--csv]  proposals show N  show REF
sign proposal:N|tb:DATE --as HUMAN --role approver|reviewer|preparer --statement TEXT [--key FILE]
post N --as HUMAN         reverse N --date DATE --as HANDLE [--memo TEXT]
recode [list|ID] --account N --as HANDLE [--pattern TEXT]
tb [--as-of DATE]         gl [--account N] [--from DATE] [--to DATE]      verify [--head HASH]
view [--port N]           interactive loopback workspace (journal, import, recode, license)
ui [--port N]             same interactive workspace as view
tax-handoff [--out FILE] [--entity-profile PATH]  sovereign.tax-handoff.v1 JSON (embeds entityType from a sibling profile)
entity-profile init --file PATH [--legal-name NAME] [--entity-type TYPE] [--ein EIN] [--address TEXT] [--street S --city C --state ST --zip Z] [--phone P] [--email E] [--out PATH]
migrate import FILE --source trial-balance [--preserve-pl]
```

Offline paid licenses: `sa license status`, `sa license activate <key>` (or `--key` / `--key-file`), and `sa license deactivate`. Verification uses the embedded Infinite Systems LLC Ed25519 public key; override with `--public-key-file` or `SOVEREIGN_LICENSE_PUBLIC_KEY`. Shared company identity: `sa entity-profile init --file entity-profile.json` from existing books (entity type is inferred; `--address` is stored as a structured object), or `sa entity-profile show --file entity-profile.json` (tax IDs masked). A prior-year `sa migrate import --source trial-balance` keeps client account codes and names and closes P&L into retained earnings on fiscal-year start unless `--preserve-pl` is set. CSV headers may use spaces, underscores, or hyphens (`account_code`, `account-code`, `acct_name`) and QuickBooks headers `account,name,debit,credit`, plus QuickBooks/Xero balance columns (`debit_balance`, `credit_balance`, `ending_debit`, `ending_credit`); a trial-balance file that yields 0 accounts is refused instead of reported as verified. `sa tax-handoff` copies `entityType`, `ein`, and `address` from `--entity-profile` or a sibling `entity-profile.json` so Tax Prep can route an S-Corp to Form 1120-S. After bank CSV intake, `sa recode list` shows suspense proposals; `sa recode N --account 6100 --as me` recodes one onto a real account and leaves the replacement pending until a person signs on a terminal and posts. A client's own `6900 Shop Supplies` is a real expense, not suspense. `sa view` opens the local interactive workspace on 127.0.0.1.

Every command takes `--books FILE` and `--json`. References look like `proposal:3`, `je:12`, `src:S-0001`, `acct:1000` and `tb:2025-12-31`. Signing a `tb:` reference approves the trial balance as of that date; if a back-dated entry later changes those numbers, `verify` warns that the sign-off is stale.

Exit codes: 0 success, 1 refused or verify failed, 2 usage error.

## Check for a newer version (`check-update`)

```sh
sa check-update          # human-readable
sa check-update --json   # machine-readable
```

This is the only time the tool looks for updates, and it happens only when you run this command. It makes one read-only HTTPS request to `https://registry.npmjs.org/sovereign-accounting/latest`, gives up after 5 seconds, and installs nothing. No command checks for updates on startup or in the background, every other command stays offline, and nothing is sent beyond the package name in the URL. It never opens the books file.

This repository is source-available commercial software in Sovereign Suite. For production or commercial updates, use the Sovereign Suite desktop installer at https://infinitesystems.org.

| Result | Output | Exit code |
| --- | --- | --- |
| Up to date | `sovereign-accounting <version> is up to date.` (or a note when your copy is newer than npm's `latest`) | 0 |
| Update available | Current version and latest version reported by the registry check | 0 |
| Not published on npm | Says no published version was found | 0 |
| Offline, timeout, or an unusable registry response | `Could not check for updates: ...` on standard error, no stack trace | 2 |

`--json` prints `{ package, currentVersion, latestVersion, updateAvailable, status, upgradeCommand?, error? }` on standard output, with `status` one of `up-to-date`, `update-available`, `unpublished` or `error`, and `latestVersion` `null` when unknown. Wrong arguments exit 2.

## Report a bug or request a feature

```sh
npx sa feedback
```

The command asks a few short questions (bug or feature, a title, what happened), drafts the report, and opens a pre-filled GitHub issue in your browser. Nothing is sent: you review the draft and submit it yourself. You can also give the answers directly:

```sh
npx sa feedback --bug --title "Intake skips a file" --message "The file is listed as skipped" --steps "sa intake drop --as me" --error-file intake.log --no-open
npx sa feedback --feature --title "Add a CSV export" --message "I want proposals in a spreadsheet" --no-open
```

Home folders, e-mail addresses, keys, tokens, bank statement rows, account and routing numbers, amounts of money and the folders your books live in are removed from the draft. The books are never opened. Read the draft before you submit it anyway. `--out FILE` saves the full text, which helps when a long report had to be shortened to fit the link. See [CONTRIBUTING.md](CONTRIBUTING.md).

When a person runs `--help` or `feedback --help` in a terminal, the help ends with a link to star the project on GitHub and a link to the issue tracker, and an interactive `feedback` draft ends with one line pointing to the repository. These lines are left out when output is piped or redirected, when standard input or output is not a terminal, when a CI variable (`CI`, `CONTINUOUS_INTEGRATION`, `GITHUB_ACTIONS`, `BUILD_NUMBER` or `TF_BUILD`) is set, and when `--json` or `--format json` or `--format sarif` is given. Running `sa` with no command, `check-update --help` and the bookkeeping commands are not changed. Importing the library prints nothing, and there is no install script.

## Using the core from code

sovereign-accounting is an **ES module package** and needs **Node.js 24 or newer**. It is declared as `"type": "module"`, so load it with `import`. Node.js 24 can also load it with `require()` through its built-in require-of-ESM support, but `import` is the documented and tested way. Older Node versions are not supported because the core uses Node 24's built-in `node:sqlite`.

```js
import { Books } from 'sovereign-accounting/core';

const books = Books.create('books.sqlite', { name: 'Example Co.' });
books.addActor({ handle: 'me', kind: 'human', displayName: 'Me' });
books.addAccount({ number: '1000', name: 'Cash', class: 'A' }, 'me');
// ...addSource, propose, subject, sign, post, trialBalance, generalLedger, verify
books.close();
```

Intake is a separate entry point with the same zero-dependency rule:

```js
import { intake } from 'sovereign-accounting/intake';

const report = intake(books, 'drop', { by: 'helper', bankAccount: '1000', offsetAccount: '9999' });
```

Amounts are `bigint` cents (`125000n` is $1,250.00). The core API trusts the actor handle it is given; the terminal confirmation lives in the CLI. See [docs/security-model.md](docs/security-model.md).

## How it protects the books, and where that stops

It is tamper-evident, not tamper-proof. Database triggers refuse edits and deletes; the journal is hash-chained; `verify` replays the journal and compares every table. Someone who can write the file can still rebuild a consistent history from scratch. That is caught only by comparing against a head hash you kept elsewhere (`verify --head`) or by key-signed sign-offs. The core does not authenticate people. The full red-team table is in [docs/security-model.md](docs/security-model.md).

## Limits

- The file format may change, and there is no migration path promised yet.
- Needs Node 24 or newer. `node:sqlite` is still marked release candidate by Node.
- One writer at a time per books file (others wait up to 5 seconds, then get a clear error).
- Quotes are only checked for CSV and text sources. PDF and image quotes are recorded as unchecked.
- Bank layouts were built against synthetic look-alike files, not real statements. Check the first proposals from any new bank. `sa ui` bank imports auto-categorize common memos (owner capital, invoice/ACH deposits, rent, utilities, office, software, payroll, owner draws, loan payments, and equipment at or above $2,500) and fall back to `6999` only when no rule matches. Proposals cannot be withdrawn yet.
- The Assistant drawer works offline for built-in questions. Connecting an OpenAI, Anthropic, xAI, or Gemini key is optional. A saved key stays in local session memory and is never shown back in the page. How-to questions search the offline Help Wiki and return the article title, a short summary, up to three wrapping steps, and a link to the full article. Send clears the chat box.
- Intake refuses files over 100 MiB and does not parse CSVs over 20 MiB or about 50,000 rows.
- `verify` holds a replay copy of the books in memory: about 600 MB at 100,000 entries. Numbers are in [docs/performance.md](docs/performance.md).
- Keep backups of `books.sqlite` and `sources/` together, and use disk encryption. The tool does neither.
- Synthetic data only in this repository. Never commit real client or personal financial data.

## Roadmap

| Phase | What |
|---|---|
| P0 (this) | Bookkeeping core, CLI, example business |
| P1 | Intake and agents. **Done:** `sa intake`, bank and card CSV extractor, receipts stored and citable, proposals list and show. **Next:** folder convention, QuickBooks PDF extractor, receipt OCR, review queue, MCP server, generated agent instructions |
| P2 | Read-only local viewer; every reference a clickable link |
| P3 | Excel-compatible workbooks; edits come back as signed change sets |
| P4 | Work papers and a bookmarked, linked PDF binder with the workbooks and sources, for an accountant |
| P5 | Browser spreadsheet editor, firm features, tax work papers (never return preparation or filing) |
| P6 | Embedding the core in host applications |

Design: [docs/architecture.md](docs/architecture.md), [docs/pipeline.md](docs/pipeline.md), decisions in [docs/adr/](docs/adr/), agent rules in [docs/agent-instructions.md](docs/agent-instructions.md).

## Development

```sh
npm ci
npm run verify     # type check, lint, data guard, tests with coverage, build, smoke test of the packed package
node examples/synthetic-small-business/run.mjs   # the synthetic demo (after npm run build)
npm run stress     # 100,000 entries; prints timings and peak memory
npm run stress:intake   # bank CSVs up to 50,000 rows through intake; prints rates and peak memory
```

Tests use Node's built-in test runner and run the TypeScript sources directly. CI runs on Linux, macOS and Windows.

## Credits

Ideas borrowed with thanks: RFC 8785 (JSON canonicalization), RFC 4180 (CSV) and the OWASP CSV-injection guidance, the balance assertions of beancount and hledger, the correcting-transfer model of TigerBeetle, and the double-entry immutability write-ups from Modern Treasury and Square. Work-paper conventions follow AU-C 230, AR-C 90 and the PCAOB's 2024 staff spotlight on generative AI.

## Conformance

Versioned cross-language JSON conformance vectors live in [`conformance/`](conformance/README.md) and are verified in CI via `test/conformance.test.ts`.

## Bookkeeping Exports and Tax Handoff

`sovereign-accounting` exports balanced Adjusting Journal Entries (AJEs), Chart of Accounts (COA), Trial Balances (TB), and a versioned `TaxSummaryJson` handoff contract directly from the CLI or the zero-I/O `sovereign-accounting/export` library entry point:

- **QuickBooks Desktop (`.iif`)**: balanced `TRNS` / `SPL` / `ENDTRNS` journal blocks + `ACCNT` chart of accounts with strict tab/newline escaping.
- **QuickBooks Online (CSV)**: QBO Journal Entry CSV, COA CSV, and Trial Balance CSV.
- **Xero (CSV)**: Xero Manual Journals CSV (signed balanced `*Amount`) and Xero COA CSV.
- **Generic Balanced GL (CSV)**: universal balanced ledger, AJE, COA, and Trial Balance CSV with ISO dates.
- **`TaxSummaryJson` (`schemaVersion: "1.0"`)**: deterministic tax-line rollups, AJE summary, and RFC 8785 + SHA-256 integrity seal for downstream tax software exporters.

All text cells are defended against spreadsheet formula injection (`=`, `+`, `-`, `@`, `\t`, `\r`) without altering signed numeric amounts, unbalanced entries beyond penny tolerance are refused, and prototype-pollution keys (`__proto__`, `constructor`, `prototype`) are rejected.

```bash
sa export --books books.sqlite --format qbd-iif --type aje --out aje.iif
sa export --books books.sqlite --format qbo-csv --type aje --out qbo-aje.csv
sa export --books books.sqlite --format xero-csv --type aje --out xero-aje.csv
sa export --books books.sqlite --format generic-csv --type tb --out tb.csv
sa export --books books.sqlite --format xero-csv --type tb --out xero-tb.csv
sa export --books books.sqlite --format qbd-iif --type tb --out tb.iif
sa export --books books.sqlite --format tax-summary-json --type tax-summary --tax-year 2026 --out tax-summary.json
```

`--tax-year` scopes the tax summary to journal entries dated `YYYY-01-01` through `YYYY-12-31` inclusive, so a prior-year entry cannot inflate the requested year's totals.

## Forensic GL Cleanup and rounding variance

Scan messy imported books without posting anything:

```bash
sa forensic scan --books books.sqlite --year 2026 --json
```

The scan reports retained-earnings rollforward breaks, abnormal-sign balances, capitalization and loan/disposal misposts, suspense, YoY spikes, PBC questions, and balanced `PROPOSED` AJEs. A person still signs and posts. Internal tie-out remains `$0.00`; external client documents may use a default `$1.00` rounding tolerance tagged `ROUNDING_VARIANCE`.

## Prior-Year Hard Lock

Close a fiscal year or period cutoff from the CLI. Ordinary `book` and `opening` entries dated on or before the lock are refused; adjusting and reversing entries stay available.

```bash
sa lock --year 2025 --as pat --reason "FY 2025 closed"
sa lock --through 2026-03-31 --as pat --reason "Q1 close"
sa lock status
```

Library users can import the root package:

```js
import { Books, form1099NecThresholdCents } from 'sovereign-accounting';
```

Form 1099-NEC Box 1 and 1099-MISC general thresholds are $600 for tax year 2025 and prior, and $2,000 for tax year 2026 and later. Form 1099-MISC Box 10 attorney gross proceeds stay at $600. C-Corp and S-Corp general services stay exempt; attorneys' fees, attorney gross proceeds, and medical/health care payments remain reportable. Payment-card and third-party network amounts under IRC §6050W are excluded from the 1099-NEC/MISC total.

## License

**Source-Available (Infinite Systems Commercial License)** — public and auditable for inspection and math verification; production/commercial use requires a Sovereign Suite license from https://infinitesystems.org.

Copyright (c) 2026 Infinite Systems, LLC. See [LICENSE](LICENSE).

## More from Tyler

Other local-first, zero-runtime-dependency tools by [Tyler Tolbert](https://github.com/ShatteredSovereign):

- [sovereign-mcp-auditor](https://github.com/ShatteredSovereign/sovereign-mcp-auditor): logs MCP traffic, shows latency and errors per server, and scans local MCP server source
- [sovereign-repo-guardrails](https://github.com/ShatteredSovereign/sovereign-repo-guardrails): small command-line checks that keep a repository honest: secret scan, dead exports, dependency audit and code-smell ratchets
- [sovereign-llm-stream-parsers](https://github.com/ShatteredSovereign/sovereign-llm-stream-parsers): dependency-free SSE stream parsers and tool-call accumulation for OpenAI-compatible and Anthropic streaming APIs
- [sovereign-ooxml-text-extract](https://github.com/ShatteredSovereign/sovereign-ooxml-text-extract): dependency-free text extraction from .docx, .xlsx and .pptx files, with limits against zip bombs
- [sovereign-pdf-extract](https://github.com/ShatteredSovereign/sovereign-pdf-extract): local-first PDF and offline OCR text extraction with review flags and citations
