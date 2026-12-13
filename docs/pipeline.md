# sovereign-accounting: pipeline

Design document for the phases after P0. Only the bookkeeping core (P0) is built; everything else here is a plan. ADRs are in [adr/](adr/).

Licenses, versions and dates below were checked live on Dec 12, 2026 (npm registry, GitHub API, project docs) unless a row says otherwise. Section 12 lists what was tried in throwaway design scripts and what was not. Those scripts are not part of this repository.

---

## 0. The flow in one picture

```
 files dropped (PDF, CSV, images, xlsx)
        |
        v
 [1 INTAKE]  detect type -> sha-256 -> duplicate check -> read-only copy -> classify
        |
        v
 [2 EXTRACT] per-type extractor -> rows, each citing source doc + page + line
        |        (agent may add proposals; code checks totals and quotes)
        v
 books.sqlite  append-only, hash-chained journal (core, zero dependencies)
        |  human sign-off posts entries
        +--------------+---------------------+------------------+
        v              v                     v                  v
 [3 XLSX]        [4 HTML views]        [5 PDF binder]     [6 viewer]        
 workbooks       work papers, index    bookmarked,        browse, review, sign,
 (editable)      (templates)           linked, with       edit sheets
        ^                                    sources
        |  edits come back as change sets (ADR 0008), never as overwrites
        v
 [7 EXPORT BUNDLE]  binder + .xlsx + sources + manifest with hashes, all links relative
```

Package split. Anything with a dependency lives outside the core.

| Package | Job | Runtime dependencies |
|---|---|---|
| `@sovereign-accounting/core` | schema, money, journal and hash chain, sign-offs, source-doc table, refs, verify, CSV reader, file sniffing | **none** (Node built-ins: `node:sqlite`, `node:crypto`, `node:fs`) |
| `@sovereign-accounting/intake` | drop zone, watch folder, classifier, extractors | pdfjs-dist, tesseract.js |
| `@sovereign-accounting/export-xlsx` | write and read workbooks, diff against snapshot | exceljs |
| `@sovereign-accounting/render-pdf` | HTML templates, print to PDF, binder assembly, bundle zip | playwright-core, @cantoo/pdf-lib, fflate |
| `@sovereign-accounting/viewer` | local web app and API; can also be embedded by a host application | pdfjs-dist, a spreadsheet editor (section 3) |
| `@sovereign-accounting/mcp` | agent tools | @modelcontextprotocol/sdk |
| `@sovereign-accounting/cli` | `sa` command | the packages above |

---

## 1. Source documents in: folders, intake, extractors

### 1.1 Folder convention (a firm can point an agent at any level)

```
<practice>/                              a firm, or one person's whole set of books
  practice.sa.json                       practice name, default settings
  inbox/                                 unsorted drop zone: the agent asks which client
  clients/
    <client-slug>/
      client.sa.json                     legal name, entity type, year end, contacts (no SSNs)
      engagements/
        <year>-<type>/                   2025-bookkeeping, 2025-review, ...
          engagement.sa.json
          books.sqlite  (+ -wal, -shm)   THE BOOKS. The only source of truth.
          inbox/                         drop zone for this engagement
          sources/ab/<sha256>.<ext>      originals, content-addressed, read-only (never edited)
          work/                          rebuildable: workbooks, html, pdf, previews
          bundles/<date>-<id>/           export bundles, never changed once written
```

- Pointing an agent or the CLI at the practice, a client folder or an engagement folder all work. The tool walks up to find `practice.sa.json` and down to find `engagement.sa.json`. If it is ambiguous, it asks.
- A normal user runs `sa init --simple "My books"`. That makes a one-client, one-engagement practice with a plain `inbox/`.
- `work/` can be deleted any time. `sources/` and `books.sqlite` cannot be regenerated, so back them up together.
- File names never carry full account numbers. Last four digits only.
- Everything is addressed by relative path inside an engagement, so the folder can be moved or zipped.

### 1.2 Intake pipeline

| Step | What happens | Written to the journal |
|---|---|---|
| Arrive | Drag and drop into the agent, `sa intake <path>`, or a watch on `inbox/`. A folder is walked in sorted order | `intake.seen` |
| Detect type | Magic bytes first (PDF `%PDF`, ZIP/OOXML, PNG, JPEG, TIFF, HEIC), then extension, then a content sniff for CSV (delimiter, header row, date and amount columns). The extension never overrides the bytes | `intake.detected` |
| Hash | Streaming SHA-256 | |
| Duplicate check | Exact hash already in `source_docs`: nothing is stored, a `source.duplicate` event points to the first copy. Same original name, different hash: stored as a new source and flagged as a possible revision (a re-run QuickBooks report). A human decides which one counts | `source.duplicate`, `source.possible_revision` |
| Store | Copy to `sources/<2 hex>/<sha256>.<ext>`, mode read-only. Original left where it was unless `--move` | `source.received` |
| Classify | Deterministic fingerprints decide (below). An agent's view is saved as a proposal. A disagreement goes to the human queue | `doc.classified` |
| Extract | Run the extractor for that kind (1.3 to 1.5). Output rows each carry a citation. The extractor also runs its own checks | `extraction.completed` |
| Propose | The agent (or a rule) proposes entries from extracted rows. Code validates balance, accounts and citations | `proposal.created` |
| Queue | Failed checks, low-confidence items, questions and proposals go to the review queue in the viewer | |

**Classifier fingerprints.** Rules on text and structure, written down in the repo with tests:
- QuickBooks reports: a title line ("Trial Balance", "General Ledger", "Profit and Loss", "Balance Sheet", aging reports), an "As of" or date-range line, an "Accrual Basis" or "Cash Basis" footer, the company name at the top, a generated-at timestamp and "Page x of y" footer.
- Bank and card CSV: header names and column count matched against known profiles, then a generic date/amount/description guess.
- Bank statement PDF: bank name, "Beginning/Ending Balance" or "Previous/New Balance", statement period.
- Receipt: an image, or a short PDF, with a total and a date.
- Everything else: `unclassified`.

### 1.3 Extractor: QuickBooks report PDFs (first)

- **Method.** QuickBooks prints a text layer. Read it with pdfjs-dist with coordinates (x, y for each text run), group runs into rows by y, find the columns from the header row's x positions, and read account hierarchy from the indent of the name column. A spike did this on a synthetic trial balance and recovered account, debit and credit columns by x position (spikes/qb-pdf-text-and-receipt-ocr.mjs).
- **Report kinds, in order.** Trial balance, general ledger, profit and loss, balance sheet, then A/R and A/P aging, transaction detail.
- **Output rows.** Each row has the source id, page, line number on the page, and the bounding box. Money is parsed into integer cents. Negatives in parentheses or with a minus are both handled.
- **Own checks (code, not the agent).**
  - Trial balance: total debits equal total credits, and match the printed totals.
  - General ledger: each account's running balance reproduces its printed ending balance. If a trial balance is also loaded, the ending balances equal it.
  - P&L and balance sheet: subtotals recompute, and net income on the P&L equals the change in retained earnings on the balance sheet when both are loaded.
  - Multi-page reports: repeated headers are dropped and a page that does not continue the previous one is flagged.
- **Scans.** A PDF with no text layer is routed to OCR and every row is low-confidence.
- **Honest limit.** I have not seen a real QuickBooks PDF. The extractor is designed from QuickBooks' common layout and built against synthetic look-alikes. Real redacted samples are needed before the README may say "supports QuickBooks". If a firm can export Excel or CSV instead, those are more reliable and get an extractor too.

### 1.4 Extractor: bank and card CSVs (second)

> **Built in P1 (first slice), with differences recorded in [ADR 0011](adr/0011-bank-csv-intake-first-slice.md):** layouts are code profiles (named banks plus a generic one that states its guesses), not yet human-approved mapping-profile rows; rows are proposed against an offset account the person names; period, overlap and printed-total checks are not built yet. What exists is described in [intake.md](intake.md).

- A **mapping profile** (which column is date, description, amount, debit, credit, balance; date format; sign convention) is proposed by code on first sight, approved once by a human, stored as an append-only row, and reused for later files with the same header.
- Checks: row count, sum of rows against the change in balance when balances are present, duplicate rows inside one file, dates outside the statement period, and overlap with an earlier file (statements that overlap a year end are kept whole and the out-of-period rows are marked, as in Tyler's personal setup).
- Each row cites the file and the line number.
- CSV reading is in core (a small RFC 4180 reader). Formula-looking cells (`=`, `+`, `-`, `@` at the start) are stored as text and flagged, so a hostile CSV cannot become a formula when exported to a workbook.

### 1.5 Extractor: receipts (third), with OCR

Receipts arrive as photos, scans or PDFs.

**OCR pick: tesseract.js, Apache-2.0** (v7.0.0, Dec 15, 2025; engine Tesseract 5.5.5, Apache-2.0, released Nov 26, 2026). It runs in-process in WebAssembly, so receipt images never leave the machine and there is no Python or system install. Spike result on a synthetic receipt image: about 260 ms, engine confidence 87, vendor, date, line items and total read correctly (spikes/qb-pdf-text-and-receipt-ocr.mjs).

Things the spike showed that matter:
- By default tesseract.js downloads language data from a CDN at run time. The shipped package must bundle the English data and set a local `langPath`, so a firm's receipts never trigger a network call.
- In v7 the default result had no per-line boxes. Request block output to get line positions for citations.
- HEIC photos (iPhone default) are not read by tesseract.js. v1 asks the user to export JPEG or share as "Most Compatible". A decoder is a later add-on, and its license must be checked first.

| Option | License (live check) | Verdict |
|---|---|---|
| tesseract.js 7.0.0 | Apache-2.0 | **Pick.** Local, no install, good enough for clean receipts |
| Tesseract 5.5.5 CLI | Apache-2.0 | Fine where installed. Same engine. Adapter later |
| OCRmyPDF v17.15.1 | MPL-2.0 | Good for scanned multi-page PDFs (adds a text layer). Python. Adapter later |
| PaddleOCR 3.8.0 | Apache-2.0 | Stronger on messy photos. Python and heavy. Optional adapter |
| RapidOCR 3.10.1 | Apache-2.0 | ONNX, lighter than Paddle. Optional adapter |
| EasyOCR 1.7.2 (Sep 2024) | Apache-2.0 | Last release is old. Skip |
| Docling 2.158.0 | MIT | Whole-document conversion, heavy. Not needed for receipts |
| A vision model reading the image | n/a | Allowed only as an agent's extra reading, labeled as agent-read, never the only citation, and only to a provider the person approved |

Receipt output: vendor, date, line items, tax, total, payment hint (last four), and the OCR text with line numbers so every number can be cited. Confidence under a set threshold, a total that does not equal items plus tax, or an unclear date all flag the row. Matching receipts to bank rows uses the idea from Tyler's receipt matcher (amount, date window, merchant alias, many-to-many, human-confirmed rows never overwritten), and proposes a match; a human confirms.

---

## 2. Extraction rows and citations in SQLite

Added in the intake phase (P1) as append-only migrations. P0 holds `source_docs`, `cites`, `proposals`, `entries`, `lines` and `signoffs` (see src/core/schema.ts).

| Table | Key columns |
|---|---|
| `classifications` | source_doc_id, kind, by (code or actor), confidence, reason, supersedes_id |
| `extractions` | id, source_doc_id, extractor id and version, started and finished, checks_json (what was checked and the result), status |
| `extracted_rows` | extraction_id, source_doc_id, page, line, bbox, row_kind (txn, tb_line, receipt_total, ...), fields (canonical JSON, money in cents), confidence (permille), flags |
| `mapping_profiles` | CSV column mappings, with the sign-off that approved them |
| `questions` | asked_by, target_ref, text, options, answered_by, answer (answer is a new row) |
| `matches` | receipt row, transaction row, allocated cents, score, reason, status auto/review/confirmed/rejected (a decision is a new row) |

Rules enforced by code:
- A proposal or extracted row with no citation is rejected.
- A citation must point at a real source, a page inside its page count, and, if it quotes text, the text must occur on that page.
- Every figure that appears in a work paper can be traced: cell, ref, entry, citation, source, page, line.

---

## 3. XLSX: workbooks, editing and the round trip

### 3.1 What "opencraft" is

There is no MIT library called OpenCraft that writes .xlsx files. The closest matches, from live searches and the GitHub API:

- **OpenCraft IDE** (github.com/visoire/opencraft-ide). A local workspace with document, spreadsheet, slide and PDF panels plus an AI assistant. Its README says "MIT OR Apache-2.0" (GitHub's license field shows no value). **Archived on Oct 25, 2026** and moved to "WorkCraft". It embeds GridCraft.
- **GridCraft** (github.com/storytold/gridcraft, by ArtCraft). An Excel-like spreadsheet written in Rust, desktop and browser (WebAssembly). XLSX is its native format. Dual-licensed MIT or Apache-2.0 (LICENSE-MIT and LICENSE-APACHE both in the repo). Created Oct 7, 2026, about 8,150 stars, pushed Dec 12, 2026. It has a command-line tool and an MCP server. Releases are nightly builds (v0.20.0-nightly on Dec 12), and it is two months old.
- Other things called OpenCraft: OpenCraft AI (opencraftai.com), a paid agent that builds spreadsheets with Python, and OpenCraft (opencraft.com), an Open edX services company. Neither fits.

GridCraft is an app, not a library our TypeScript code can call to write a file. It is a good free tool for a person to open and edit our workbooks, and its CLI might serve as a second recalculation check. It is not a dependency.

### 3.2 Writing and reading workbooks

| Option | License | Status (Dec 12, 2026) | Verdict |
|---|---|---|---|
| **ExcelJS 4.4.0** | MIT | Last npm release Dec 2024; repo last pushed Jan 21, 2025; 839 open issues | **Pick.** Reads and writes styles, sheet protection, unlocked cells, data validation, very-hidden sheets, defined names, hyperlinks and cached formula results. All tested (spikes/xlsx-and-pdf-outline.mjs); LibreOffice opened the file and read the same values |
| SheetJS CE 0.20.3 | Apache-2.0 | Current builds are only on cdn.sheetjs.com. The `xlsx` package on npm is frozen at 0.18.5 (2022). Pro is separate | Reading and cross-checks only. As far as I know the community edition does not write cell styles (a Pro feature). I did not confirm that in its docs this session |
| write-excel-file 4.1.13 | MIT | Released Dec 11, 2026 | Writing only. Not evaluated in depth |
| xlsx-populate 1.21.0 | MIT | Last release 2020 | Skip |
| @univerjs (server import/export) | commercial | | Not usable under MIT |
| LibreOffice headless | MPL-2.0 | | Test tool only: recalculate and convert. Not a dependency of the package |
| Own minimal writer on node:zlib | MIT | | The fallback if ExcelJS rots. The adapter interface keeps this possible |

Risk to state: ExcelJS is in low maintenance, and an `npm audit` of the design script's whole tree (ExcelJS, the pdf-lib fork, puppeteer-core) reported 8 issues (6 moderate, 2 high). I did not attribute them package by package. P3 must audit ExcelJS alone, pin versions and keep the adapter.

### 3.3 Workbook layout

One workbook per engagement per export, `workbooks/<client>-<period>-workpapers.xlsx`:
- `Index` (every paper: ref, title, preparer, reviewer, date, status, link)
- `Legend` (tickmark symbols, meaning, machine or human)
- one sheet per work paper (`B-1`, `B-2`, ...) with a header block (client, period, ref, purpose, source, procedures, results, conclusion; REF section 3.1)
- `TB`, `Journal`, `Sources` (each source with its hash and link), `Gaps`
- a very-hidden `_meta` sheet with the generation id

Formulas stay live (sums, tie-outs) so a reader can follow them, and carry cached results computed by code. Sheet protection locks everything except input cells and the entry-proposal rows (no password; it is a guardrail). A test recalculates every workbook with LibreOffice headless and compares each cell to the books. This repeats Tyler's own "recalc to 0 errors" step.

### 3.4 Editing: in the browser and in real Excel

The model is ADR 0008. In short: a workbook is a projection; edits come back as an attributed, hashed change set, diffed against the stored snapshot; formulas and totals are never applied from a file; a human signs the diff; nothing is overwritten.

**Browser editor comparison** (live checks):

| Option | License | Status | Notes |
|---|---|---|---|
| **Univer** (`@univerjs/*`) | Apache-2.0 core | 1.6.3, Dec 10, 2026; 32.6k stars; pushed Dec 12 | Full spreadsheet (formulas, formatting, snapshot JSON). Its XLSX import/export, collaboration server and some features are commercial (README "Scope and licensing"; pricing page says commercial production use of the paid parts needs a plan). We use only the Apache-2.0 packages and do XLSX ourselves. Risk: open-core vendor |
| FortuneSheet | MIT | 1.0.4, Nov 6, 2025; last push Dec 15, 2025 | Fallback. XLSX through a third-party plugin |
| Jspreadsheet CE | MIT (repo LICENSE) | 5.0.4, Aug 2025; pushed Oct 14, 2026 | Lighter, grid-style. npm license field is blank, so confirm the LICENSE file in the tarball. Pro is paid |
| Handsontable | non-commercial or commercial dual license | Active | **Excluded.** Not MIT-compatible for a public MIT repo with commercial users |
| Luckysheet | MIT | Archived | Skip |
| x-spreadsheet | MIT | Last push Aug 2024 | Skip |
| GridCraft web | MIT or Apache-2.0 | 2 months old, nightly | An app, not an embeddable component. Recommended as a desktop or hosted editor for people, not as our editor |
| AG Grid Community, Tabulator | MIT | Active | Data grids, not spreadsheets. I did not check which spreadsheet-style features are paid |

**Pick:** Univer behind a small `SheetEditor` interface (load snapshot, get edits, set read-only ranges), Apache-2.0 packages only, versions pinned, FortuneSheet as the swap. The editor appears in the viewer in phase P5; before that, edits go through real Excel, LibreOffice or GridCraft with the round trip.

**Real Excel round trip, step by step:**
1. `sa export workbooks` (or the viewer's Download) writes the xlsx and records the generation.
2. The person edits in Excel. They may also sort, filter or add their own columns; those never reach the books.
3. `sa import workbook <file>` (or Upload in the viewer) stores the file as a source document, diffs it, and opens a change set.
4. The viewer shows the diff. A human signs it. Code appends the results.
5. The next export reflects them.

---

## 4. HTML templates and PDF

Work papers are rendered from the books by HTML templates (one per paper kind: lead schedule, bank rec, AJE log, TB, tickmark legend, index, cover), with print CSS. The same templates serve the viewer. Templates read data through a typed view layer. They never query the database directly and never contain business logic.

**Print engine pick: headless Chromium through playwright-core (Apache-2.0, 1.66.0, Dec 10, 2026).** It prints the HTML with an outline built from headings (`outline: true`, added in Playwright 1.42 and documented as stable) and keeps same-page links as PDF links. It uses the Chrome the user already has. No browser download is bundled.

| Option | License | Verdict |
|---|---|---|
| **playwright-core** | Apache-2.0 | **Pick** |
| puppeteer-core 26.1.0 | Apache-2.0 | Equivalent. Its `outline` option is labelled experimental, so Playwright is preferred. Most of the design scripts used puppeteer-core; the outline test also passed on playwright-core. Re-run the link spike on playwright-core in P4 |
| WeasyPrint v70.0 | BSD-3-Clause | A real alternative: no browser, bookmarks and attachments built in. Python only. Keep as a second renderer behind the same interface |
| wkhtmltopdf | LGPL-3.0 | Archived since 2022. Skip |
| Typst 0.15.1 | Apache-2.0 | Not HTML. Skip |
| Paged.js 0.4.3 | MIT | Last release 2023. Skip |
| mupdf | AGPL-3.0 | Excluded |

Requirement: Chrome or Chromium must be installed. If not found, the tool says so and falls back to the WeasyPrint adapter if present, else it still writes the HTML pack and the workbooks.

---

## 5. The bookmarked PDF binder

The binder is one HTML document printed in one call. That matters for links (section 7): Chromium writes same-page links as PDF named destinations, and printing papers separately and merging them loses those.

Order:
1. Cover (client, period, preparer, reviewer, status, books head hash, generated-at, how to read this).
2. Index master (every paper with ref, title, preparer, reviewer, date; each row is a link).
3. Tickmark legend (each symbol, its meaning, machine or human, and a list of papers that use it).
4. Work papers by index order (B-1, B-2, ...). Header block as in REFERENCE section 3.1. Each tickmark is a link to the legend. Each reference is a link to the paper it names.
5. Journal of adjusting entries (one anchor per entry, with its citations).
6. Source pages: for each cited source page, a reserved "slot" page. After printing, code draws the real page into the slot (pdf-lib `embedPdf` and `drawPage`). The slot is a real page of the binder, so its destination stays valid.
7. Sign-off page (who signed what, hash, date).

**Bookmarks.** Chromium's heading outline is kept as the base. Code then rewrites the outline from the binder index, because source pages and appendices have no headings: Binder, Cover, Index, Legend, each paper (with sub-items), Journal, Sources (by S-number, then page), Sign-offs. pdf-lib has no outline API, so a ~60-line writer builds the outline objects directly. A spike did this and poppler's `pdftohtml -xml` read the resulting outline back.

**PDF library comparison** (live checks):

| Tool | License | Status | Outline | Verdict |
|---|---|---|---|---|
| **@cantoo/pdf-lib 2.11.1** | MIT | Sep 15, 2026 | No native API (checked); low-level objects work (spiked) | **Pick.** Maintained fork. Original pdf-lib 1.17.1 is from Nov 2021 |
| pdf-lib 1.17.1 | MIT | Last release Nov 2021 | none | Avoid |
| @libpdf/core 0.5.4 | MIT | Released Dec 6, 2026, very new | Not checked | Watch |
| pikepdf 10.18.4 | MPL-2.0 | Dec 5, 2026 | Yes: `open_outline()` in its docs | Python. Good for a P4 cross-check script, not a TS dependency |
| qpdf 12.4.3 | Apache-2.0 | Dec 5, 2026 | Structure checks (`--check`) | CLI. Use in CI to validate the binder file. Not installed during design, so not tested yet |
| pdfcpu 0.16.4 | Apache-2.0 | Oct 27, 2026 | Has a bookmarks command (docs page 404 on my fetch, not confirmed) | Go binary. Option for validation |
| pypdf 7.3.1 | BSD-3 per project (GitHub's license field is blank) | Dec 8, 2026 | Yes | Python. Cross-check only |
| mupdf 1.28.6 | AGPL-3.0 | | | Excluded |

Source embedding modes: `cited-pages` (default: only the pages that are cited), `full`, `none`. All originals and the workbooks are also attached to the PDF as embedded files (pdf-lib supports attachments), so a lone PDF still carries them.

---

## 6. Export bundle (what goes to the accountant)

The package contains the actual .xlsx workbooks alongside the bookmarked PDF binder. Layout:

```
<client>-<period>-<yyyymmdd>-<id>/
  README.txt                 plain steps: open index.html or Binder.pdf; what is in each folder
  index.html                 static viewer: no server, relative links to everything below
  manifest.json              every file: path, sha256, bytes, media type, role, made-from
  manifest.sha256            one line: the hash of manifest.json
  binder/
    Binder.pdf               bookmarked, linked, with index, legend, source pages, attachments
  workbooks/
    <client>-<period>-workpapers.xlsx
  sources/
    S-0001_<original-name>.pdf   originals, unchanged bytes (hash equals the hash in the books)
  ledger/
    trial-balance.csv
    journal-entries.csv
    chart-of-accounts.csv
  signoffs/
    signoffs.json            who signed what, role, content hash, chain head, optional signature
  verify/
    chain-proof.json         chain head hash, entry count, engagement id (no data)
    books.sqlite             only with --include-books (for a recipient who wants to run verify)
```

`manifest.json` (shape):

```json
{
  "format": "sovereign-accounting-bundle/1",
  "bundle_id": "…",
  "created_at": "2026-12-12T20:00:00-06:00",
  "tool": {"name": "sovereign-accounting", "version": "0.1.0"},
  "engagement": {"id": "…", "client": "Example Widget Co. (SYNTHETIC)", "period": "2025-01-01/2025-12-31"},
  "books": {"head_hash": "…", "journal_count": 1234, "chain_ok": true},
  "files": [
    {"path": "binder/Binder.pdf", "sha256": "…", "bytes": 0, "role": "binder", "made_from": "books@head"},
    {"path": "workbooks/…-workpapers.xlsx", "sha256": "…", "bytes": 0, "role": "workbook", "generation_id": 7},
    {"path": "sources/S-0001_….pdf", "sha256": "…", "bytes": 0, "role": "source", "ref": "src:S-0001"}
  ],
  "link_check": {"result": "pass", "links_checked": 0, "run_at": "…"}
}
```

- `manifest.sha256` plus the `bundle.created` event in the books (which stores the manifest hash) mean a recipient, and later the firm, can show the package is the one that was produced.
- A human can sign the manifest hash with an ed25519 key (`manifest.sig`).
- The zip is deterministic (sorted entries, fixed timestamps; fflate, MIT, 0.8.4), so the same books give the same zip hash.
- `sa verify-bundle <folder-or-zip>` checks that every manifest file exists and hashes right, no extra files exist, and the link check passes.
- Spreadsheets sorted or edited after export are the recipient's own work. The README says so.

---

## 7. Links everywhere (ADR 0010)

### 7.1 Address scheme

`wp:B-2`, `je:17`, `src:S-0001`, `src:S-0001#p3`, `src:S-0001#p3.l12`, `tm:V`, `acct:1000`, `sig:5`, `chg:3`. Core resolves a ref to the artifact or fails.

### 7.2 HTML viewer (and `index.html` in the bundle)

| Thing | Route | Element id |
|---|---|---|
| Work paper | `#/wp/B-2` | `wp-B-2` |
| Journal entry | `#/je/17` | `je-17` |
| Source document at a place | `#/src/S-0001?page=3&line=12` (opens the original beside the extracted row, with the line highlighted) | `src-S-0001` |
| Tickmark | `#/tm/V` (legend entry, with the papers that use it) | `tm-V` |
| Account | `#/acct/1000` | `acct-1000` |
| Sign-off, change set | `#/sig/5`, `#/chg/3` | |
| Live server | `/api/…` for data; `/files/src/S-0001` streams the read-only original | |

Every index ref, cross-reference, tickmark, citation and entry number is an `<a href="#/…">`. Back links are generated too ("referenced from"). In a bundle, source links are relative file links such as `../sources/S-0001_…pdf#page=3`.

### 7.3 PDF binder

| Link | Done as | Works in |
|---|---|---|
| Index ref, cross-reference, tickmark, entry number | Internal GoTo through a named destination (Chromium output, kept as is) | Standard PDF. pdf.js read all test destinations correctly. I did not click in other viewers |
| Citation to a source page | GoTo to the slot page that holds that page inside the binder | Same as above. This is the link that works everywhere, which is why sources go into the binder |
| "Open the original file" | `GoToR` (open another PDF at page n) with a relative path, or a relative URI action for non-PDF files | Acrobat resolves relative file actions (Adobe's docs). pdf.js has basic support for relative links to PDFs and needs a base URL. Chrome's viewer has a long-open issue with relative links and does not navigate `file://` |
| The same files as attachments | Embedded files (the PDF's EmbeddedFiles) | Acrobat has an Attachments panel. pdf.js shows attachments in its sidebar. Chrome's viewer has no attachments panel (Chrome/PDFium can read them, the UI does not show them) |
| Back to index | GoTo to `index` from every page header | As above |

So the design depends on internal links for everything a reader must follow, and treats relative file links and attachments as extras. When a viewer ignores them, the visible text next to each still states the file path in the bundle, and `index.html` in the bundle opens the same files with ordinary browser links.

The relative file links are written in two steps. HTML uses a marker scheme (`x-bundle:sources/S-0001.pdf#page=3`) so Chromium keeps the string. After printing, code rewrites each one into a GoToR or URI action with a path relative to the PDF. The spike did this and pdf.js read them back.

### 7.4 XLSX

| Link | Done as |
|---|---|
| Ref to another paper | `=HYPERLINK("#'B-2'!A1","B-2")` |
| Tickmark to legend | `=HYPERLINK("#'Legend'!A7","V")` |
| Entry number | `=HYPERLINK("#'Journal'!A17","JE-17")` |
| Source citation | `=HYPERLINK("../sources/S-0001_….pdf","S-0001 p.3")`. Excel resolves a relative path from the workbook's folder (Microsoft docs), so the workbook lives in `workbooks/` and the path goes up one level |
| Link to the binder | `=HYPERLINK("../binder/Binder.pdf#nameddest=wp-B-2","B-2 in binder")`. The `#nameddest` part depends on the PDF viewer Excel hands the file to. To confirm in the P4 play-test |

HYPERLINK formulas are used everywhere, with the visible text cached, so the import step can read them back and the link-check can parse them. Excel in Protected View, and Excel for the web, can block or ignore relative file links. The README says to enable editing and keep the folder together. This is the same relative-link approach Tyler's receipt matcher used for its year folders.

---

## 8. Viewer (everything human-viewable)

`sa serve` starts a local web app on 127.0.0.1 only. It is read-only until a human signs in for a session (a token the human sees in their terminal, not available to MCP agents).

Screens: practice and client list, ledger (accounts, trial balance, journal, entry detail with lines, citations and sign-offs), sources (open the original, with the extracted rows beside it and cited lines highlighted; PDF display through pdfjs-dist, Apache-2.0), intake queue (what arrived, duplicates, classification, extraction checks), review queue (proposals, low-confidence items, questions), work papers, workbooks (download, upload, browser editor), change sets (diff, sign), gaps, chain status, bundles.

A host application can embed the same app (ADR 0006), so every place the books are shown uses one code base.

---

## 9. Link-check test (fails the build)

`npm run linkcheck`, part of `verify` and CI. It builds a bundle from the synthetic client, then:

1. **HTML.** Collect every `id`, `href`, `src` and route. Each `#/…` route must resolve through `resolveRef`. Each relative file link must exist. Each `#page=n` must be within the page count.
2. **PDF.** With pdfjs-dist, read every link annotation. Named destinations must exist and point at a real page. GoToR and relative URI targets must exist in the bundle and, for PDFs, the page must exist. Every attachment must match a manifest entry.
3. **XLSX.** Read every hyperlink and every `HYPERLINK()` formula. Sheet names and cells must exist. File targets must exist and stay inside the bundle.
4. **Cross-output.** Every ref used in the books for this engagement appears in each output that should show it, and resolves in all of them.
5. **Rules.** No absolute path, no `file:` scheme, nothing that leaves the bundle root, no backslashes. Every file is in the manifest and every manifest file exists with the right hash.
6. **Moved and zipped.** Zip the bundle, unzip into a different directory with spaces and non-ASCII characters in the name, and run 1 to 5 again.
7. **Negative tests (the check must fail when it should).** Delete a source file; rename a sheet; remove a slot page; change one byte of a source; add an absolute path. Each must make the check fail with a message naming the dangling link.
8. **Reports** a table of every failure: output, location, link, reason.

Not covered by this test: how a particular viewer behaves when you click. P4's play-test adds a manual click-through in Acrobat Reader, Firefox, Chrome and Excel.

---

## 10. Libraries and licenses at a glance (live checks, Dec 12, 2026)

| Stage | Pick | License | Version and date |
|---|---|---|---|
| Database | node:sqlite (built in) | Node's | RC (Stability 1.2) per Node docs; SQLite 3.54.1 in Node 24.22.3 |
| Hashing, signing | node:crypto (built in) | Node's | |
| PDF text and positions | pdfjs-dist | Apache-2.0 | 6.5.438, Nov 1, 2026 |
| OCR | tesseract.js | Apache-2.0 | 7.0.0, Dec 15, 2025 |
| CSV | own reader in core | MIT | |
| XLSX write and read | exceljs | MIT | 4.4.0, Dec 2024 |
| Browser spreadsheet editor | @univerjs/* (Apache-2.0 packages only) | Apache-2.0 | 1.6.3, Dec 10, 2026 |
| Desktop editor for people | Excel, LibreOffice (MPL-2.0), GridCraft (MIT or Apache-2.0) | | not dependencies |
| Recalc check in tests | LibreOffice headless | MPL-2.0 | |
| HTML to PDF | playwright-core | Apache-2.0 | 1.66.0, Dec 10, 2026 |
| PDF assembly, outline, links, attachments | @cantoo/pdf-lib | MIT | 2.11.1, Sep 15, 2026 |
| Zip | fflate | MIT | 0.8.4, Dec 7, 2026 |
| MCP | @modelcontextprotocol/sdk | MIT on npm (1.32.2); the project is moving new code to Apache-2.0 | |
| Tests | vitest, fast-check, Stryker | MIT | not re-checked this session |

---

## 11. Quick starts (planned; most of these commands do not exist yet)

### 11.1 For one person, not an accountant

What this does: you give it your bank files and receipts. It reads them, suggests entries, and shows you what it found and how sure it is. Nothing becomes part of your books until you approve it. It never files taxes.

1. Install it (needs Node 24 or newer). Run `sa init --simple "My books"`. It makes a folder called My books.
2. Drop your files into the folder named `inbox`: bank and card CSVs, PDF statements, receipt photos (JPEG or PNG), QuickBooks reports if you have them.
3. Tell your AI assistant: "Use sovereign-accounting on the My books folder." It sorts the files, reads them and suggests entries. It will ask you when it is not sure.
4. Run `sa serve` and open the page it shows. Start with "Needs your attention".
5. Click an entry to see the document it came from, with the line highlighted. Approve the good ones, fix or reject the rest. Approving is your signature, and only you can do it.
6. Want to use a spreadsheet? Click Download workbook, change it in Excel, then Upload it back. You will see exactly what changed before you approve anything.
7. Click Make package for your accountant. You get a folder with a PDF binder, the Excel files, your documents and a list that proves nothing was changed. Everything inside is linked, and it still works if you move or zip the folder.

### 11.2 For an accounting firm

1. Make the practice: `sa practice init "Firm name"`. Add each person who will sign: `sa actor add --human "Name" --role preparer` (and reviewer, approver). Agents are added as agents and cannot sign.
2. Add a client and an engagement: `sa client add`, `sa engagement add 2025-review`. Each engagement is one folder with one books file.
3. Point an agent at the client's folder of source documents, or drop everything into the practice `inbox/`. The agent asks which client when it is unclear. It classifies, hashes, stores and extracts each file, skips duplicates, and proposes entries with citations. Its instructions come from `docs/agent-instructions.md`.
4. The preparer works the review queue in the viewer: failed tie-outs first, then low-confidence items, then questions, then routine proposals. Batch approval is available for items that passed every check.
5. Generate workbooks. Staff and clients can edit them in Excel. Importing a workbook shows a diff. Formula or total edits are not applied; staff propose an adjusting entry instead.
6. Preparers and reviewers sign work papers. A sign-off is tied to the paper's exact content, and shows as invalid if the content changes.
7. `sa bundle` builds the package: bookmarked PDF binder, the workbooks, the sources, ledger CSVs, sign-offs and a hashed manifest. `sa verify-bundle` checks it. Send the zip and the manifest hash.
8. Roll forward to the next year when ready (later phase).

---

## 12. What was tried during design, and what was not

Tried in throwaway design scripts (Node 24.22.3, Chrome 157, LibreOffice, poppler):
- The first schema sketch ran on node:sqlite and passed 11 checks: agent sign-off refused, unbalanced entry refused, entry without sign-off refused, update and delete refused, absolute path refused, duplicate hash refused, chain verifies, tampering is detected, bigint reads.
- ExcelJS writes a protected sheet with unlocked input cells, a validation list, a very-hidden meta sheet, a defined name and a formula with a cached result. LibreOffice opened it and gave the same values. ExcelJS read back the protection and the formula.
- Chromium print (puppeteer-core) with a heading outline, and a playwright-core print with an outline: both worked. Merging with the pdf-lib fork and writing our own outline: poppler read it back.
- Internal links, evidence slot pages and relative-link rewriting: pdf.js resolved all four named destinations to the right pages and read the rewritten file actions.
- QuickBooks-style trial balance text with positions, from a synthetic PDF, via pdfjs-dist.
- Receipt OCR on a synthetic image via tesseract.js.

Not tested: any real QuickBooks PDF; clicking links in Acrobat, Chrome, Firefox or Excel; qpdf and pikepdf (not installed); ExcelJS audit alone; Univer, FortuneSheet or GridCraft running.

---
