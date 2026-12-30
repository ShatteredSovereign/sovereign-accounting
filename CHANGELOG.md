# Changelog

## Unreleased (0.0.0, pre-alpha)

- The Transactions screen accepts many client files at once. Bank and card CSVs, payout summaries, vendor rosters, card-statement PDFs, images, and engagement letters are stored. A file that cannot be parsed is listed with the reason and is never dropped. Classification reads only the header row, so a long statement is not treated as unparsed. Card-statement PDFs whose transaction ids use underscores are read the same way as hyphenated issuer ids.
- Close Workpapers (`/close`) adds dollar-input screens for opening balances, prior-year takeover facts, cutoff review, fixed assets and dispositions, loans, 1099 vendor summaries, and property or class tags. Workpapers live in a sidecar next to `books.sqlite`. Opening existing books still leaves the SQLite file untouched.
- `sa tax-handoff` and the UI export keep `sovereign.tax-handoff.v1` and add an optional `closePacket` (`sovereign.tax-handoff.close.v1`) with Schedule L beginning/ending balances, officer pay, wages, nondeductibles, distributions, fixed assets, loans, 1099 vendors, property tags, and unparsed sources. The contract is documented in `docs/tax-handoff-contract.md`, with a synthetic sample in `docs/samples/tax-handoff-close-sample.json`.
- Receipt OCR, wash-sale lot accounting, and IRS form preparation are still out of scope. Images are stored and previewed; amounts from those documents are entered on Close Workpapers.

- The Windows installer workflow now builds and publishes only the installer matching `installer-vX.Y.Z`, with a checksum generated from that executable. It preserves an existing same-version installer, such as the mirrored native desktop installer, and fails if a release already contains conflicting installer assets.

- `sa intake` treats 1099-B and 1099-DA files as tax-lot realization schedules: every lot that shares a `sale_txn_id` is kept, lot ids are distinct from activity `txn_id`s, and those reports no longer propose cash or suppress Coinbase/Kraken/Fidelity activity CSV sales. On-chain wallet and DEX ledger CSVs with `onchain_action` and USDC principal/fee columns are read as signed USDC cash; zero-USDC transfers are skipped.
- `sa intake` reads Coinbase/Kraken `net_usd_cash_change` and Fidelity `net_cash_change_usd` CSVs, plus 1099-B and 1099-DA realization feeds (`date_sold` with `proceeds_box_1d` or `net_proceeds_box_1f`). Umpqua Business Visa PDFs reconstruct blank-line `TXN_ID` / date / description / amount blocks and honour the printed sign convention. Chase Ink PDFs keep `CIPAY-*` autopay payments and dedupe on issuer `txn_id` so distinct `CI25-*` charges are never collapsed. Folder drops no longer treat Section 1256, loan, bill-of-sale, reimbursement, or IRS notice PDFs as credit-card statements.
- Period Close screen (`/period-close`) lets a CPA pick any accounting period and lock or reopen it with a required reason memo. The prior-period exception report runs automatically before lock, including late backdates whose transaction date and recorded-at date cross a month-end or year-end, plus unresolved forensic findings and rounding exceptions scoped to the selected through-date. Close never auto-runs on January 1. Lock and reopen write actor, seat, reason, and timestamp to the append-only audit trail. Unexpected UI server errors return a generic JSON body; stacks stay in the server log.
- In-app Terms of Use now cite the Infinite Systems Source-Available License 1.0 instead of an MIT license. Accepting the previous Terms hash requires a fresh clickwrap acceptance.
- Forensic GL Cleanup Engine (`sa forensic scan [--year YYYY] [--json]`) flags retained-earnings rollforward breaks, negative cash/AP/AR, abnormal-sign balances, expensed capital purchases at or above $2,500, misposted loan payments and asset disposals, large `6999`/suspense balances, YoY variances (`>= 25%` and `>= $1,000`), and `> 3x` median posting spikes. It writes plain-English PBC questions and balanced `PROPOSED` AJEs (`is_aje: true`) that never auto-post. The Reports screen has a **Forensic GL Cleanup & PBC** card with **Run Forensic Cleanup** and **Draft correcting AJEs to Review Queue**.
- Two-tier rounding variance: internal ledger and generated-schedule math stay at a strict `$0.00` tie-out. External client documents (1099s, K-1s, brokerage statements, whole-dollar prior returns) use a configurable tolerance (default `$1.00` / 100 cents). Variances within tolerance are logged as `ROUNDING_VARIANCE` and do not fail the tie-out; larger deltas raise `CPA_EXCEPTION` with the exact cent difference.
- README public copy now names version 0.2.0, drops the stale unpublished-on-npm and pre-alpha/0.0.0 claims, points production updates at the Sovereign Suite desktop installer, and places the export and prior-year lock sections before License.
- In-app Bug Report and Feature Request now POST only the live support allowlist (`kind`, `title`, `description`, `appVersion`, `platform`, `buildHash`, `contactEmail`). Nested `diagnostics`, `replyEmail`, and `telemetrySent` are not sent, because the support endpoint rejects unknown fields.
- Settings and License Check for Updates now report the real installed version and installer tag, query the Infinite Systems update endpoint (GitHub `installer-v*` releases as fallback), and can download a SHA-256-verified installer. Feedback can be sent to support after local redaction. Windows installer upgrades keep `setup.json`, `data/`, and `license-activation.json` and write `installer-version.json`.
- The workspace shell is locked to the viewport: the top bar and bottom disclaimer stay pinned, the sidebar scrolls on its own, and only the main pane scrolls long pages such as `/ingestion` and `/reports`. License & Billing links keep a visible gap, ingestion table headers stay sticky with an opaque background, and the ingestion status line reports the indexed document total, last-scan skips, and years found on indexed rows.
- The AI drawer keeps a column layout on every route, including the first `/` load: header on top, scrolling Help Wiki / chat / BYOK body, and the chat box pinned at the bottom. Reloading no longer repeats cached assistant turns or leftover bare dollar lines. Legacy Ingestion sticky headers use an opaque card background so scrolled rows cannot show through, and the results table shows a Year column (`2025`, `2024`, or `—`). The Zero-Login Solo Mode upgrade card says Multi-Seat Firm Server unlocks Partner and Staff logins, role permissions, Offline TOTP 2FA with printed recovery codes, and 1-click Partner local reset. Ctrl+Shift+R and Cmd+Shift+R stay with the browser hard-reload.
- Assistant Help Wiki cards wrap full bullet text inside the drawer. Cash replies no longer repeat a bare dollar amount under the sentence. The chat hint stays on the input placeholder. The AI drawer and BYOK accordion ease open and closed in 180ms. Legacy Ingestion shows Filename, fills Year from the path or document text, offers **Show all (N)** past 15 rows, and reports skipped media files in the summary.
- Trial Balance puts abnormal balances in the opposite column (overdrawn cash as a credit, debit-balance equity as a debit, credit-balance A/R as a credit) so total debits still equal total credits. Bank-feed rules now categorize payroll/wages, owner draws, loan principal payments, and equipment purchases at or above $2,500.
- Firm Server seats can turn on offline RFC 6238 TOTP 2-step verification with a Base32 setup key, `otpauth://` URI, and 8 printed single-use recovery codes. Login then requires a 6-digit authenticator code or an unused recovery code. Recovery codes are stored only as salted SHA-256 hashes and burned on use. A Partner can locally reset a staff seat password or 2FA; the action is written to the hash-chained Firm Audit Log. No cloud account is required.
- Intake Tray PDF drops extract text operators only, so a clean binary invoice such as `invoice-acme-1042.pdf` reports `Clean` with zero findings instead of treating stream bytes as control characters.
- Legacy folder scans skip video and audio files (`.mp4`, `.webm`, `.mov`, `.avi`, `.mp3`, `.wav`) and skip zip archives that sit in generic dump folders. Top-level files and generic folders such as `screenshots-v2`, `videos`, `exports`, and `tmp` use the active workspace entity name as the Client column.
- The Assistant drawer clears the chat box on Send, answers how-to questions with the article title, a short summary, and up to three bullet steps plus **Open full article**, and shows the BYOK explainer at 14px in primary ink.
- `/reports` stacks Profit & Loss, Balance Sheet, and Trial Balance as full-width tables that keep headers and currency columns inside the viewport at 1280×800 and 1024×768, including with the AI drawer open. Review Queue source filenames wrap inside the card. The Intake Tray drop zone highlights on drag and shows **Release to ingest file**. The Terms of Use overlay is a lighter dim so the welcome screen behind it stays readable.
- The Windows Suite launcher opens a dedicated Edge or Chrome app window (`--app`, no tabs or URL bar) at 1360×860, and falls back to the default browser only when neither browser is installed.
- Bank deposits whose memo is an abbreviated invoice or ACH/wire/direct deposit (`ACH DEPOSIT ACME LLC INV 1042`) categorize to `4000` Gross Receipts. Owner capital, opening deposits, contributions, loans, and transfers still match equity or liability first.
- Intake Tray drops of clean PNG, PDF, and other binary documents sanitize filename and extracted text only, so a clean receipt or invoice reports zero findings instead of scanning raw bytes as text.
- The Assistant drawer shows **Offline Assistant Ready · No AI key needed**, plus a collapsible **Optional: Connect Your Own AI Key** section with a plain-English guide, provider picker, masked key field, Save Key, and Remove Key. Asking “what is BYOK?” or “how do I add an AI key?” returns the same explanation. Keys stay in local session memory and are never echoed back.
- The Assistant drawer header is **Built-in Quick Lookups · Optional AI Key (BYOK)**. How-to questions such as “how do I back up?” search the offline Help Wiki and return the top article title, summary, steps, and a link to open the full article at `/help-wiki`.
- The Assistant drawer keeps chat history in `sessionStorage` for the active workspace and renders each user and assistant message in its own bubble. The Reports Balance Sheet shows Current Period Net Income when non-zero, plus Total Equity and Total Liabilities & Equity. Approving proposals or starting a new import clears the skipped-duplicate banner. Legacy Ingestion uses the active entity name when a folder has no client subfolder.
- Bank CSV / OFX / QBO imports fingerprint each row (date, amount, normalized description, account, plus FITID when present) against open proposals and posted entries, skip duplicates, and show a visible skipped-duplicate warning so re-importing the same statement cannot double-count. Imports auto-categorize against the active Chart of Accounts (owner capital to equity, client payments to revenue, rent/utilities/office/software to the matching expense) and fall back to `6999` only when no rule matches. Open proposals can be recategorized inline before approval.
- The AI Assistant drawer is on by default. Deterministic chat answers cash/bank balance, trial balance, balance sheet, pending proposals, and posted net income (noting open proposals). The drawer keeps a scrollable multi-turn history and the submit button is labeled Send.
- Binary PNG/JPEG/GIF/WebP/PDF/XLSX/XLS/ZIP/DOCX uploads sanitize filename and extracted text only. Clean PNG and PDF files report zero sanitization findings.
- Transactions auto-refresh after Universal Drop-Anything Ingest; Legacy Ingestion refreshes the docs-indexed badge after a whole-folder run. First-run setup selects the matching Chart of Accounts template for Solo business and CPA firm. The Reports page renders the live Trial Balance. Printer preview no longer uses inline styles or SVG `height="auto"`.
- The Windows installer publish job passes `--repo` / `GH_REPO` so `gh release create` works without a local git checkout.
- Fresh workspaces show a plain-English Home checklist, **Welcome — Here's What Sovereign Can Do**, with one-click jumps for intake, folder scan, review, Assistant, reconcile, reports, and modules. Steps auto-check as the user completes them. **Guide & Features** in the header reopens the list after it is hidden. The Assistant drawer includes three starter questions.
- Flexible year-end close (`sa close-year --through YYYY-MM-DD`) computes integer-cent net income, proposes a balanced closing entry into retained earnings, records an immutable milestone snapshot, and locks `closedThrough`. Close never auto-runs on January 1. Auto-reversing accruals (`autoReverse`) stage a linked reversing proposal on the first day of the next period. Entry dates are compared with immutable `recorded_at`; `sa close-exceptions` reports unclosed prior years, late backdates, soft-close overrides, reopenings, and post-filing drift. Every proposal gets an atomic `txn_packet_id` and audit envelope. CPA `sovereign.accounting.aje.v1` payloads import as tagged packets. Packet and exception JSON can be PII-redacted for BYOK model context.

- Clean Alpha Windows installer sources live in `installer/windows/`. The `Build Windows Installer` workflow builds a self-contained `Sovereign-Suite-Setup-0.2.0.exe` with a bundled Node 24 runtime, all 11 suite modules, a hidden launcher, and a per-user Inno Setup install. Silent CI installs pass `/SP- /VERYSILENT /CURRENTUSER` and write `inno-install.log`. `sa ui` stays up when started from that launcher (no TTY) unless `--once` is passed. The launcher runs `sa ui --port 4173` and never passes `--host`.
- `sa intake` accepts alternate date headers (`txn_date`, `transaction_date`, `trans_date`, `post_date`, `posting_date`, `posted_date`, `trade_date`, `settlement_date`, and ISO `timestamp` prefixes). Generic credit-card feeds detect negative-charge and positive-charge sign conventions, with `--card-sign` as an override, so purchases always credit the card liability. Rows with distinct external ids (`transaction_id`, `txn_id`, `fitid`, `id`, `reference_id`) are kept even when date, merchant, and amount match; overlapping files still skip a repeated id. Card PDF statements stitch fragmented extractor output, read common layouts (including Nov–Jan yearless dates), and brokerage or crypto CSVs propose cash amounts to the offset account with a review memo.
- `sa recode` updates the suspense proposal onto the target account and leaves the replacement pending. It never signs or posts, including when `--as` names a human in a non-TTY script. Uncategorised line memos are cleared. A person still runs `sa sign` (TTY content-hash prompt) and `sa post`.
- Credit-card CSV/OFX feeds that list charges as positive amounts now credit the card liability and debit the offset account. Payments and refunds debit the card. Named Chase, Bank of America, and Capital One card layouts keep their existing purchase-negative signs.
- Trial-balance import treats QuickBooks headers `account,name,debit,credit` as code, name, debit, and credit, so client codes and classes are kept. Xero `Prepayment` and `Sales Tax` types map to asset and liability. Codeless Excel names `Prepaid*` are assets; `Bank Fees`, `Bank Charges`, `Bank Service Charges`, and `Merchant Fees` are expenses.
- `sa export --type tb` writes Xero CSV and QuickBooks Desktop IIF trial balances.
- `sa tax-handoff` copies top-level `ein` and `address` from the entity profile whenever those fields are configured, alongside `taxIds.ein`.

- `sa intake` reads multi-page credit-card PDF statements (Chase Ink, Umpqua Visa, and similar layouts) offline with the built-in PDF text extractor, falling back to local `pdftotext` when it is installed. Each row keeps `txn_date` and `post_date`, gets a deterministic `transaction_id` (issuer reference or content hash), and overlapping files are deduplicated so the same charge is never proposed twice. `--tax-year YYYY` proposes only rows whose `txn_date` falls in that year and lists prior-year cutoff items, including prior-year checks that clear in January.
- Chase, Capital One, and generic card CSVs now keep both transaction date and post date. Proposals use `txn_date` so a December charge that posts in January stays in the year it was made.
- Year-aware 1099 engine: TY 2025 and earlier keep the $600.00 NEC/MISC threshold; TY 2026 and later use $2,000.00 under OBBBA (P.L. 119-21). Card and third-party network rails (PayPal Goods & Services, Stripe card, Square, credit/debit card) are excluded from 1099-NEC/MISC under Treas. Reg. §1.6041-1(a)(1)(iv). 1099-MISC Box 1 rents and Box 6 medical payments are classified separately; corporations stay exempt except for legal services and medical payments. S-Corp distributions above AAA that come from C-Corp AE&P are reported on 1099-DIV Box 1a/1b.

- `sa tax-handoff` embeds top-level `entityType` (and `legalName` / `taxIds.ein` / address when present) from `--entity-profile` or a discovered sibling/workspace `sovereign.entity-profile.v1` file (`entity-profile.json` or `*-entity-profile.json`). Tax Prep can route an S-Corp packet to Form 1120-S without a separate `--entity-profile`. When no profile exists, `entityType` is omitted.
- Trial-balance CSV import accepts `debit_balance` / `debitbalance` / `ending_debit` and `credit_balance` / `creditbalance` / `ending_credit` header aliases. A file that still yields 0 accounts continues to fail with a non-zero exit.
- Trial-balance and bank CSV parsers normalize headers by trimming, lowercasing, turning `_` and `-` into spaces, and collapsing whitespace, so `account_code`, `account-code`, `acct_code`, and `account_name` import cleanly. A non-empty trial-balance CSV that yields 0 accounts now fails with the detected headers and expected columns instead of exiting 0 with `trial balance verified: true`.
- Recode treats suspense by holding-account name or dedicated codes `6999`/`9999`. A client's real `6900 Shop Supplies` is never listed as uncategorized suspense; when a trial-balance import claims `6900` as a named expense, `9999 Uncategorized Suspense` is added if no other suspense account remains.
- Trial-balance import keeps the client's own account codes and names. Unused template accounts at the same code are renamed through an append-only `account.renamed` journal event; a posted account is never silently relabeled. `1200 Accounts Receivable` is no longer remapped onto template `1100`.
- A prior-year trial balance posted as a fiscal-year opening (`YYYY-01-01` by default) closes revenue and expense into retained earnings so the new year's P&L starts at `$0.00`. Pass `--preserve-pl` to keep mid-year year-to-date P&L balances.
- `sa entity-profile init` infers `entityType` from the books, stores `--ein` as `taxIds.ein`, documents `--ein` / `--entity-type` / `--legal-name` / `--address` / `--phone` / `--email` / `--out`, and writes `--address` or `--street`/`--city`/`--state`/`--zip` as a structured address object.
- Trial-balance migration classifies accounts by explicit type/class, then standard COA number prefixes (`1xxx` asset through `6xxx`–`9xxx` expense), and uses name keywords only when no numeric code exists. Contra-assets such as Accumulated Depreciation stay assets.
- `sa recode` lists suspense proposals and posted suspense entries and recodes them by id or description pattern onto a real GL account, with a journal audit trail.
- `sa view` (without `--out`) and `sa ui` serve the interactive loopback workspace: journal entry form, CSV drag-and-drop import, suspense recode queue, and license/updates panel. `--out` still writes the static read-only HTML viewer.
- `sa entity-profile init` writes a canonical `sovereign.entity-profile.v1` file from existing books and flags. `sa tax-handoff` exports `sovereign.tax-handoff.v1` with `schemaVersion` and structured trial-balance rows (`accountCode`, `name`, `class`, numeric cents).

- Embedded Infinite Systems LLC production Ed25519 public key for offline `SOV1` license verification. `sa license status|activate|deactivate` and the local `sa ui` License panel work with zero config; `--public-key-file`, `SOVEREIGN_LICENSE_PUBLIC_KEY`, and explicit session/API overrides still win. Verification stays offline with no phone-home.
- Canonical `sovereign.entity-profile.v1` reader, writer, validation, masking (`maskEntityProfile` / `maskTaxId`), and unknown-field round-trip. CLI: `sa entity-profile show|write`. Library: `sovereign-accounting/profile`.
- Tax summaries (`sa export --format tax-summary-json --tax-year YYYY`) and other tax-year aggregations include only journal entries dated inside the requested year (`YYYY-01-01` through `YYYY-12-31`, or the requested period). A prior-year entry no longer inflates `totalExpenseCents`.
- `sa lock [--year YYYY | --through YYYY-MM-DD] --as <human> --reason "..."` records a Prior-Year Hard Lock on the books journal. `sa lock` / `sa lock status` prints the cutoff. Ordinary book and opening entries dated on or before the lock are refused.
- Package root export: `import { Books } from "sovereign-accounting"` resolves through `package.json` `exports["."]`.
- Form 1099-NEC and 1099-MISC thresholds follow the tax year: $600 for TY 2025 and prior; $2,000 for TY 2026+ except 1099-MISC Box 10 attorney gross proceeds, which stays at $600.
- 1099 classification no longer blindly exempts C-Corps and S-Corps: general services stay exempt, while attorneys' fees (1099-NEC), attorney gross proceeds (1099-MISC Box 10), and medical/health care payments (1099-MISC Box 6) remain reportable. §6050W card/TPN amounts are excluded from the eligible total. Missing W-9 on a reportable payee flags backup withholding at 24%.

- Zero-PII Support Info: `support-info [--json] [--license-file <path> --public-key-file <path>]` prints app, exact package version, short build SHA, tax/rules pack version, entitlement tier, license type, entitled-through date, and OS/arch/Node only. The local Web UI gains a collapsed **Support Info** panel with **Copy Support Info** and an `mailto:support@infinitesystems.org` link carrying only that header. No telemetry, no network calls.
- Offline Ed25519 license entitlement support (`src/support/licensing.ts`): verifies `SOV1.<payload>.<signature>` keys and reads `license_type`, `entitled_through`, and `snapshot_branch`; `isVersionEntitled(releaseDate, releaseSemver, entitlement)` allows releases dated on or before `entitled_through` plus critical patches on the same `major.minor` branch. The account email inside a signed key is never copied into Support Info.
### Added

- Sovereign Portable Exchange v1.0 (`src/exchange/`, `sovereign-accounting/exchange`, `sa exchange export-handoff|import-handoff|export-aje|import-aje`): additive-only `schemaMajor: 1` envelope with SHA-256 integrity, acceptance of any `schemaMinor`, preservation of unknown fields and `extensions`, prototype-pollution key stripping, balanced integer-cent checks, idempotent CPA AJE import and a never-backwards Prior-Year Hard Lock, so an old perpetual client and a newer CPA release can exchange books without a forced file upgrade. See `docs/portable-exchange.md`.

- Zero-telemetry offline build-age hint (`src/cli/update-notice.ts`): bakes `TOOL_RELEASE_DATE` (`2026-12-24`) and prints one stderr line pointing to `check-update` on interactive TTYs once a build is >90 days old (silent in CI, pipes, `--json`, `--format=json`, `--quiet`, or with `NO_UPDATE_NOTIFIER`; zero network calls, watchers, or state files).
- Explicit opt-in `sa update [--dry-run] [--json]` and `sa check-update --apply [--dry-run] [--json]`: detects global npm/pnpm/yarn/bun installs and upgrades via direct argument list (no shell), while leaving local `node_modules`, `npx` caches, and source checkouts untouched and printing the exact upgrade command.

- `sa --version` and `sa -v` print the version from `package.json` and exit 0. They are answered before any other argument is parsed, so they work without a books file and offline. `--help` lists them.

### Changed
- Package keywords add `local-first`, `cli`, `ai-agents`, `nodejs` and `typescript`.
- README: the opening sentence names it a local-first double-entry bookkeeping CLI and library for Node.js.
- `llms.txt`: adds When to use, When not to use (pre-alpha, not for real books), a quickstart from source, supported inputs, and sibling packages.

- JSDoc on every exported class, function, constant and type of the public `sovereign-accounting/core` (36 exports) and `sovereign-accounting/intake` (32 exports) entry points, so editors show what each one is for.
- GitHub Actions in CI are pinned to full commit SHAs (`actions/checkout` v7.0.1, `actions/setup-node` v7.2.0) instead of moving version tags.
- README: says plainly that the package is an ES module package and needs Node.js 24 or newer, and adds a "More from Tyler" section linking the GitHub profile and the sibling repositories.

### Repository

- Added `.github/dependabot.yml` (weekly npm and GitHub Actions update proposals, never merged automatically), `.editorconfig`, `.github/PULL_REQUEST_TEMPLATE.md`, `CODE_OF_CONDUCT.md` (Contributor Covenant 2.1), `llms.txt`, and `.github/workflows/release.yml`. The release workflow runs on `v*` tags, verifies on Linux, Windows and macOS, checks that the tag matches `package.json`, and attaches the packed tarball to a GitHub release. It publishes to npm with OIDC provenance only when the repository variable `NPM_PUBLISH` is `true`, which it is not while the package is pre-alpha and unpublished.

- Interactive command line: `--help` and `feedback --help` end with `Star it on GitHub` and `Send feedback` links, and an interactive `feedback` draft ends with one line pointing to the repository. The lines appear only for a person at a terminal. They are not printed when output is piped or redirected, when a CI variable is set, or with `--json` or `--format json|sarif`. Running `sa` with no command, `check-update --help` and the bookkeeping commands are not changed. Library imports print nothing, and no install script was added.

- `sa check-update [--json]`: asks the npm registry once whether a newer version is published, and prints the upgrade command when one is. It is manual only: nothing checks for updates on startup or in the background, and every other command stays offline. A package that is not on npm is reported as not published (exit 0); offline, a timeout (5 seconds) or an unusable response exits 2 with a short message and no stack trace.

### Public launch polish

Added
- `examples/synthetic-small-business/`: a 100% synthetic quarter of books (two statements, notes, chart of accounts) and `run.mjs`, which drives the real `sa` command end to end: intake, 69 cited proposals, refusals, sign-off through a pseudo-terminal, trial balance, profit and loss and reconciliation to both statements, `verify`, and a tamper check. `generate-data.mjs` rebuilds the data from a seed.
- `docs/demo/2026-12-21-synthetic-walkthrough.md` with the captured output, and `docs/demo.gif`.
- Tests that the data is reproducible and carries no real-looking identifiers, and that the demo runs and ties out (skipped on Windows, which has no pseudo-terminal for the sign-off).
- README: CI, license, Node and dependency badges, the demo GIF, a short case for local-first double-entry with no SaaS, and a synthetic-demo quickstart.


### Built-in feedback

Added
- `sa feedback`: drafts a bug report or feature request and opens a pre-filled GitHub issue that you review and submit yourself. No token, server or telemetry. Options: `--bug`, `--feature`, `--title`, `--message`, `--steps`, `--expected`, `--actual`, `--proposal`, `--alternatives`, `--error`, `--error-file`, `--out`, `--no-open`, `--gh` (creates the issue with the gh tool only after you confirm, or with `--yes`).
- Redaction before anything is shown: home folders become `~`; e-mail addresses, API keys and tokens, Bearer and authorization headers, long secrets and environment-variable values are replaced. For bookkeeping, it also removes whole bank and card statement rows and headers (including records that run over two lines), account, routing, card, IBAN and tax-id numbers, amounts of money, and the folders a books file sits in. An attached books database is replaced by a marker. The books are never opened.
- The link is kept to 6,000 characters; longer reports are shortened in the link and printed in full.
- GitHub issue forms for bugs and feature requests.

### P1, first slice: intake

Added
- `sa intake <file|folder>`: PDFs, images (PNG, JPEG, GIF, TIFF, WEBP, HEIC) and CSVs are detected by their bytes, hashed, deduplicated by SHA-256 and stored read-only as source documents. Symbolic links are never followed; hidden files, the books file and the books' own `sources/` are skipped and listed; files over 100 MiB are refused before copying. A different file under a name already seen is flagged as a possible revision.
- A zero-dependency bank and card CSV reader (`sovereign-accounting/intake`): Chase checking and card, Bank of America checking and card, Wells Fargo (no header), Capital One card and 360, and a generic profile that states its guesses. Quoted fields, BOM, CRLF/LF/CR, UTF-16LE and Windows-1252, signed or debit/credit or typed amount columns, three date orders. Exact integer cents.
- Each bank row becomes a proposed entry (bank or card account against an offset account) citing the stored file and line, with the description as a checked quote when it is verbatim on that line. Nothing is posted.
- Fixed during review
- A file or folder that the operating system would not let intake read (permission denied, or removed while the folder was being read) stopped the whole intake with a crash. It is now skipped with a reason, and the rest of the folder is still taken in.

Extractor self-checks: running balance (either order), totals, possible duplicate rows, formula-looking text, skipped lines. One unreadable row and the file proposes nothing.
- Migration 2: an append-only `extractions` table and `extraction.recorded` journal event, replayed by `verify`. P0 books files are upgraded on open. Each extraction names its format version (`extraction_ver`), hash algorithm (`hash_alg`) and the hash of the source bytes it read (`source_hash`), all inside the hashed journal payload, following the journal and sign-off pattern; `verify` refuses unknown identifiers (`EXTRACTION_ALG_UNKNOWN`) and a source hash that does not match its document (`EXTRACTION_SOURCE`).
- `sa proposals list` (`--csv` export with formula-injection protection, a citation column) and `sa proposals show N` (each citation's file hash and line). `sa proposals` still works.
- A core RFC 4180 CSV reader with line numbers and hard limits, and a formula-safe CSV writer.
- `npm run stress:intake`; property and red-team tests for the parser and intake.

Changed
- Media sniffing also recognises GIF, TIFF, WEBP and HEIC.
- Quote checks reuse the last source's lines, so proposing thousands of rows from one CSV stays linear.

Known limits
- Bank layouts are built against synthetic look-alikes, not real statements. No categorisation, no human-approved mapping profiles, no statement-period or printed-total ties, no withdrawing a proposal, no OCR or PDF text yet.

### P0: bookkeeping core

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

### Fixed

- Feedback redaction: the home directory's trailing `/` and `\` characters are now trimmed by a linear scan instead of a `/[\\/]+$/` replace, which CodeQL flagged as polynomial (`js/polynomial-redos`). Results are unchanged.

## 0.2.0 - 2026-12-27

- Clean Alpha release. Includes the Wave 1-3 fresh-buyer fixes: tax-handoff embeds entityType, legalName, and EIN from a sibling entity-profile.json; trial-balance import accepts debit_balance/credit_balance headers and underscore headers, keeps client account codes and names, and closes prior-year P&L; suspense recode no longer treats a real 6900 Shop Supplies as suspense.
