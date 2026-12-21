# sovereign-accounting: architecture

This is the design for the whole project. Only the bookkeeping core (phase P0) is built so far; the README says exactly what works today. Companion documents: [pipeline.md](pipeline.md) (source document to bookmarked binder, with a library and license for each stage), [adr/](adr/) (one short record per decision), [agent-instructions.md](agent-instructions.md) (the rules every agent follows) and [security-model.md](security-model.md) (what the integrity checks do and do not protect against).

---

## 1. What it is, and who it is for

An open-source (MIT) bookkeeping and work-paper tool in which agents do the mechanical work and people stay in charge.

**Two kinds of users, same tool:**
- A normal person who drops bank files and receipts on an agent and wants tidy books and a package for their accountant.
- An accounting firm that points an agent at a client's folder of source documents (QuickBooks PDF reports, receipts, bank and card CSVs) and wants reviewed, signed, indexed work papers.

**The rule that shapes everything:** agents propose, code proves, humans sign. Only code adds tickmarks. Agents never sign.

---

## 2. Decisions

| Decision | ADR |
|---|---|
| Public under MIT from the first pull request | 0001 |
| Name: sovereign-accounting | 0002 |
| Bookkeeping first: ledger and journal-entry core; the work-paper binder comes later on top | 0003 |
| Agents never sign; sign-offs bound to a content hash; only code adds tickmarks | 0004 |
| SQLite, append-only, hash-chained journal, built-in node:sqlite, zero-dependency core | 0005 |
| The core is built to be vendored into other applications, with an MCP server and an embeddable viewer | 0006 |
| Tax stops at work papers. No return preparation, no filing | 0007 |
| Everything human-viewable; spreadsheet edits come back as signed change sets | 0008 (proposed) |
| Usable by individuals and firms: folder convention, intake, shipped agent instructions | 0009 (proposed) |
| Click-through links everywhere, relative, with a link-check that fails the build | 0010 (proposed) |

---

## 3. Architecture

### 3.1 Flow

```
files -> intake (detect, hash, dedupe, store read-only, classify) -> extractors (cite source, page, line)
      -> proposals (agent) -> code checks -> human sign-off -> books.sqlite (append-only, hash-chained)
      -> projections: xlsx workbooks | HTML work papers | bookmarked PDF binder | viewer
      -> export bundle (binder + xlsx + sources + ledger csv + signoffs + hashed manifest)
      <- edits come back only as change sets, diffed against what was generated, signed by a human
```

### 3.2 Packages

| Package | Job | Runtime dependencies |
|---|---|---|
| core | schema, money, journal and hash chain, sign-offs, source docs, refs, verify, CSV | **none** |
| intake | drop zone, classifier, extractors (QuickBooks PDFs, bank CSV, receipt OCR) | pdfjs-dist, tesseract.js |
| export-xlsx | write, read and diff workbooks | exceljs |
| render-pdf | HTML to PDF, binder assembly, bundle zip | playwright-core, @cantoo/pdf-lib, fflate |
| viewer | local web app and API, embeddable by a host application | pdfjs-dist, Univer (Apache-2.0 packages only) |
| mcp | agent tools (propose-only) | @modelcontextprotocol/sdk |
| cli | the `sa` command | the above |

The core never makes a network call and never calls a model.

### 3.3 Who does what

| Step | Agent | Code | Human |
|---|---|---|---|
| Receive a file | Hands it over | Detects type, hashes, skips exact duplicates, stores read-only, classifies by fingerprint | Settles near-duplicates and classification disagreements |
| Extract | May read and quote | Runs the extractor and its tie-out checks (trial balance foots, statement ties to printed totals, quote is on the cited page) | Looks at anything flagged |
| Propose entries | Proposes with citations | Rejects anything unbalanced, uncited or pointing at a missing account | Approves, rejects or edits by proposing |
| Post to the books | Never | Appends entries after a sign-off exists | **Signs** (batch sign-off allowed) |
| Tickmarks | Never | Writes machine marks only after doing the check | Writes human marks with an evidence link |
| Work papers | Drafts text with cited claims | Fills numbers from the books, checks references | Preparer and reviewer sign |
| Workbook edits | May describe a change set | Diffs, classifies, applies only what is allowed after a sign-off | Signs the diff |
| Export | May start it | Builds, hashes, link-checks | Sends it; optionally signs the manifest |

### 3.4 Integrity mechanisms (all in the core)

1. Every table is append-only (triggers). Corrections are new rows.
2. `journal` is a hash chain. `verify()` checks every link and that every domain row matches its journal payload.
3. Money is integer cents. Entries must balance. The trial balance sums to zero.
4. A sign-off is a row with a human actor and the sha-256 of the signed content. If the content changes, the sign-off shows invalid.
5. `entries.signoff_id` is NOT NULL: nothing is posted without a human sign-off.
6. An insert trigger refuses a sign-off from a non-human actor.
7. Source files are content-addressed and read-only. `verify()` rechecks their hashes.
8. Every claim carries a citation, and code checks the quote.
9. The chain head goes into every sign-off and every bundle manifest, so a copy handed to someone else can be compared with the original.

Honest limits:
- A hash chain shows tampering. It does not stop someone who can rewrite the whole file, unless the head was recorded somewhere else.
- "Only humans sign" is enforced by the database, the MCP tool list and an interactive sign path. An agent with a shell inside a human's open session could still run the CLI. Optional ed25519 signing with a key the agent cannot read closes most of that gap.

Tested in P0: see test/schema.test.ts and test/tamper.test.ts, and the results in [security-model.md](security-model.md).

---

## 4. Domain model

**Books (P0, built):** actors (human, agent, code), accounts, journal entries and lines (signed integer cents), proposals, sign-offs, source documents, citations, the journal. Schema in src/core/schema.ts.

**Later migrations:** classifications, extractions and extracted rows, mapping profiles, questions, receipt matches (P1); workbook generations and cell snapshots, change sets (P3); work papers, references, tickmarks, review notes, PBC items, lifecycle and retention dates (P4 onward). All append-only.

**Work-paper conventions** come from the research file (REFERENCE.md) and carry over from v1 unchanged: stable paper ids separate from display indexes (B-1), a header block (purpose, source, procedures, results, conclusion), references that point at ids, a tickmark legend with symbols defined once, machine and human tickmarks, preparer and reviewer sign-off bound to content, review notes never deleted, and index, lead and tie-out generated from the books so they cannot drift.

**Money:** bigint cents in the API, INTEGER in SQLite, signed (debit positive, credit negative), formatted by normal balance. No floats anywhere in the core.

---

## 5. Source documents to a bookmarked PDF (summary of PIPELINE.md)

| Stage | Pick | License |
|---|---|---|
| Hash, store, duplicate check | core (node:crypto) | built in |
| QuickBooks PDF reports | pdfjs-dist text with coordinates | Apache-2.0 |
| Bank and card CSV | core CSV reader plus approved mapping profiles | MIT |
| Receipts (OCR) | tesseract.js (local, no network once the English data is bundled) | Apache-2.0 |
| Workbooks (.xlsx) | ExcelJS | MIT |
| HTML templates to PDF | Chromium through playwright-core | Apache-2.0 |
| Binder assembly, outline, links, attachments | @cantoo/pdf-lib (pdf-lib has no outline API; we write the outline objects) | MIT |
| Zip | fflate | MIT |
| In-browser spreadsheet editor | Univer, Apache-2.0 packages only, behind an interface | Apache-2.0 |

**Is there an "OpenCraft" spreadsheet library?** There is no MIT library called OpenCraft that writes .xlsx. The closest match is OpenCraft IDE (archived Oct 25, 2026, moved to WorkCraft), which embeds **GridCraft**, a Rust, Excel-like spreadsheet with native XLSX, dual-licensed MIT or Apache-2.0, two months old, desktop and browser. It is an app, not a library. It is a good free editor for our workbooks and is recommended to people as one, not used as a dependency. For writing files from code, ExcelJS (MIT) is the pick. Detail in PIPELINE section 3.1.

**Risks:**
- ExcelJS is in low maintenance (last release Dec 2024). It sits behind an interface. A small own writer on node:zlib is the fallback.
- Univer's open core excludes its XLSX import/export and collaboration server, which are commercial. We use only the Apache-2.0 packages and do XLSX ourselves. FortuneSheet (MIT) is the swap.
- Chrome or Chromium must be installed to print PDFs. WeasyPrint (BSD-3, Python) is the second renderer.
- node:sqlite is a release candidate. Node 24 runs it. Electron 43 bundles Node 24.23.0, so desktop hosts can run the core if they expose node:sqlite.

---

## 6. Human edits, intake and links (summary)

**Edit round trip (ADR 0008).** A workbook is a projection. An edit, from Excel, LibreOffice, GridCraft or the browser editor, becomes a change set: the file is stored as a source document, then diffed against the snapshot of what was generated. Input-cell edits become superseding classifications or annotations. New rows in the entry area become proposed adjusting entries. Edits to formulas or totals are not applied and are recorded as findings. Deleted rows are findings, never deletions. The change set records the importing human and the file's claimed author separately. A human signs the diff before code appends anything. The next export regenerates from the books.

**Intake and agent instructions (ADR 0009).** A practice folder holds clients, each holding engagements, each holding one `books.sqlite`, a read-only `sources/` store and a rebuildable `work/`. The intake pipeline is drop, detect, hash, dedupe, store, classify, extract, propose, queue. The rules every agent follows (never sign, always cite source, page and line, flag low confidence, never alter a source, ask when unsure) ship as one master text that generates the skill file and the MCP server's instructions, and a test fails if they drift. The MCP server exposes no sign, approve, post or edit-history tool.

**Links (ADR 0010).** Every index ref, cross-reference, tickmark, citation and journal entry is a link: hash routes in the viewer, GoTo links in the PDF, HYPERLINK cells in the workbooks. Source pages are placed inside the binder so a citation works in any PDF viewer; originals and workbooks are also attached and sit beside it for relative links, which only some viewers follow. A link-check test fails the build on any dangling reference, in every output, and again after the bundle is zipped and unzipped somewhere else.

**Multiple books and policy lenses (ADR 0011).** The journal is the one source of truth. Historical-cost, mark-to-market, cash, accrual, book, tax and custom books are deterministic projections of it under named, versioned policies, never extra entries in it. Mark-to-market adjustments live only in their own book, valuation inputs are cited evidence, any two books can be reconciled, and people sign off a book for one policy version. Design only; not built yet.

**Export bundle.** Binder PDF, the .xlsx workbooks, the original sources, ledger CSVs, signoffs, a chain proof and a manifest that hashes every file. Layout in PIPELINE section 6.

---

## 8. Stack, layout, gate and play-test

- TypeScript, ESM, strict compiler flags. **Node 24 or newer**, because the core needs node:sqlite.
- **Gate:** tsc, eslint (zero warnings; complexity 15; 1,000 lines per file), vitest with coverage (90% on core, proposed), property tests, mutation tests on money, hashchain, ledger and signoff (threshold 80, proposed), stress (1M journal rows), red team, CI on three operating systems, repo guardrails, the data guard, and the link-check.
- **Play-test:** pack the tarball, install it clean, follow the README literally with real inputs, run the MCP server in the free MCP Inspector, drive a full agent-assisted session on the synthetic client, sign as a human, edit a workbook in LibreOffice and import it, build a bundle, unzip it elsewhere, run verify-bundle and click through the links in free viewers (Firefox, Chrome, Acrobat Reader). No paid tools.

---

## 9. Privacy

- No client data in the repo. The data guard fails on SSN, ITIN and EIN shapes and on any sqlite, sources or clients path.
- Synthetic fixtures only. Placeholder identifiers.
- OCR runs locally. The English data ships in the package, so receipts cause no network call.
- Agents receive document text only through the MCP tools, and the instructions say to send nothing to a service the person did not approve.
- Account numbers: last four digits only, in names and notes.
- Disk encryption is the user's job in v1 and the README says so.

---

## 10. Phases

Each phase ends only on a green gate plus a play-test PASS, and the work is cut so that two code-writers never share files.

| Phase | Milestone | Exit evidence |
|---|---|---|
| P0 | Bookkeeping core (built): schema, money, hash chain, journal entries, sign-offs, source-doc table, refs, verify, minimal CLI, synthetic generator, tests | CI green; tamper tests pass; play-test PASS |
| P1 | Intake and agents: folder convention, drop zone, classifier, QuickBooks PDF and bank CSV extractors, proposals and review queue, MCP server, agent instructions generated and drift-tested | Synthetic QuickBooks-style reports and CSVs go from drop to proposed entries with citations; MCP Inspector session passes |
| P2 | Viewer and links: read-only local web app, source viewer with highlights, ref routes, receipts with OCR | Every ref in the ledger resolves in the viewer; link-check for HTML passes |
| P3 | Workbooks and the edit round trip: export, LibreOffice recalc test, import, diff, change sets, sign | An Excel edit becomes a signed change set; a formula edit is refused and reported |
| P4 | Work papers and the binder: templates, index, tickmark legend, bookmarked linked PDF, source slots, attachments, bundle with manifest, `verify-bundle`, full link-check including unzip elsewhere | Bundle passes link-check and verify; manual click-through |
| P5 | Browser spreadsheet editor (Univer), firm features (multi-client, roles, batch sign-off), roll-forward, tax work papers (tax-basis TB, book-to-tax, M-1/M-2). No computation of liability, no filing | Year-2 file from year 1; M-1 ties on the synthetic client |
| P6 | Embedding: a host application vendors the core, registers the MCP server and shows the viewer | A host drives a full session end to end |

---

## 11. Norms and where this deliberately differs

| Area | Norm | This design |
|---|---|---|
| Storage | Database-backed engagement file (CaseWare, CCH) | SQLite, append-only, hash-chained; corrections are new rows |
| Sign-off | Structured record, UI flag on change | Bound to a content hash; invalid by recomputation; humans only |
| Tickmarks | Human-applied symbols | Machine marks only after code did the check; human marks need evidence |
| AI role | Drafts, human reviews | Agents propose with citations; code checks; humans sign. Enforced in the database and the tool list |
| Spreadsheet edits | Edit freely, no trail | Edit freely, then a diff against what was generated becomes a signed change set |
| Links | Hyperlinks, often absolute | Relative everywhere, link-checked, survive moving or zipping |
| Ledger format | Plain-text accounting (beancount, hledger) | Same fold-and-assert thinking, but a database agents write to through an API |
| Entries | GnuCash transaction and splits | Same multi-line model, with kinds (book, adjusting, reversing, opening, tax) |
| Tax | MeF XML and computation engines | Work papers only |

---

## 13. Open questions

**None that blocks work.** Defaults are set and can be changed later.

Input that would help (not blocking):
1. **Real QuickBooks PDF samples**, redacted: a trial balance, a general ledger, a P&L and a balance sheet. Until we have them the extractor is built on synthetic look-alikes and the README must not claim QuickBooks support.
2. Which index scheme and tickmark legend small firms commonly use, so the default binder looks familiar.

Defaults that may change: Node 24 as the minimum; Univer as the browser editor (open-core vendor risk); ExcelJS as the writer (low maintenance); Chromium for PDFs. Each sits behind an interface, so changing one later is cheap.

ADRs 0008, 0009 and 0010 are proposed and will be settled before the phases that build them.

---

## 14. What was not verified

- No real QuickBooks PDF was seen. Extraction was tested on a synthetic page.
- Links were checked structurally with pdf.js and poppler, not clicked in Acrobat, Chrome, Firefox or Excel. Viewer behavior is from the cited sources.
- qpdf, pikepdf and pdfcpu were not run. Univer, FortuneSheet and GridCraft were not run.
- ExcelJS's own security audit was not isolated.
- Coverage and mutation thresholds are proposals.

---

## 15. Sources

Live checks, Dec 12, 2026:
- Node.js sqlite stability: https://nodejs.org/api/sqlite.html
- Electron headers index (Electron 43.9.x ships Node 24.23.0): https://electronjs.org/headers/index.json
- Playwright PDF options, outline since v1.42: https://playwright.dev/docs/api/class-page
- Puppeteer PDF options (outline marked experimental): https://pptr.dev/api/puppeteer.pdfoptions
- SheetJS license: https://docs.sheetjs.com/docs/miscellany/license/ ; install: https://docs.sheetjs.com/docs/getting-started/installation/nodejs
- Univer scope and licensing: https://github.com/dream-num/univer ; pricing: https://univer.ai/pricing
- GridCraft: https://github.com/storytold/gridcraft ; OpenCraft IDE (archived): https://github.com/visoire/opencraft-ide
- OpenCraft AI: https://opencraftai.com
- LibreOffice licenses: https://www.libreoffice.org/about-us/licenses/
- pikepdf outlines: https://pikepdf.readthedocs.io/en/latest/topics/outlines.html
- WeasyPrint CLI (attachments): https://doc.courtbouillon.org/weasyprint/stable/api_reference.html
- Chromium relative links in its PDF viewer: https://issues.chromium.org/issues/40194028
- pdf.js relative links: https://github.com/mozilla/pdf.js/issues/13769 ; attachments: https://github.com/mozilla/pdf.js/issues/17274
- Excel relative link behavior: https://support.microsoft.com/en-us/excel/work-with-links-in-excel
- Package versions, licenses and dates from the npm registry and GitHub API (exceljs, pdf-lib, @cantoo/pdf-lib, playwright, puppeteer, pdfjs-dist, tesseract.js, fflate, Univer, FortuneSheet, Jspreadsheet CE, Handsontable, tesseract, OCRmyPDF, PaddleOCR, RapidOCR, EasyOCR, Docling, qpdf, pikepdf, pdfcpu, pypdf, WeasyPrint, Typst, wkhtmltopdf, mupdf, the MCP SDK).

Carried from v1 and the research file (all checked Dec 12, 2026): REFERENCE.md sources; beancount design doc; hledger checks; TigerBeetle correcting transfers; Modern Treasury immutability and double entry; Square Books; PCAOB generative AI spotlight (Jul 2024); AICPA Audit Data Standards; RFC 8785.
