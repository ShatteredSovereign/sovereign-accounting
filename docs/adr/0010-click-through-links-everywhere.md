# ADR 0010: Every reference is a link, and links are relative

Status: proposed, Dec 12, 2026. To be settled before P2 builds it.

## Context
A work-paper reference, a cross-reference, a tickmark, a source citation and a journal entry must each jump to or open the thing they name, and keep working after the bundle is moved or zipped.

## Decision
1. **One address scheme.** Every artifact has a stable reference: `je:17`, `proposal:3`, `src:S-0001`, `acct:1000`, `sig:5`, `tb:2025-12-31` (built in P0, `src/core/refs.ts`), and later `wp:B-2`, `tm:V`, `chg:3`. A reference can carry a place inside it: `src:S-0001#p3` (page), `#p3.l12` (line), `#p3@x,y,w,h` (region).
2. **Each output turns references into its own kind of link:** hash routes in the HTML viewer, internal GoTo links in the PDF binder, `HYPERLINK` formulas in workbooks.
3. **Relative only.** No absolute paths, no `file:` URLs, nothing that climbs out of the bundle root.
4. **The PDF carries its sources.** Source pages are placed into the binder, so a citation is an internal link that works in any PDF viewer. Originals and workbooks are also attached and sit beside it.
5. **A link-check test fails the build** on any dangling reference, in every output, and again after the bundle is unzipped to a different path.

## Evidence from design scripts (Dec 12, 2026)
- Chromium print keeps same-document links as GoTo annotations with named destinations; they survived re-saving with pdf-lib, and pdf.js resolved them to the right pages.
- Merging separately printed PDFs loses those destinations, so the binder is printed as one HTML document and source pages are drawn into reserved pages afterwards.
- Viewer behavior is from published sources, not from clicking in each viewer. A manual click test in Acrobat Reader is on the P4 play-test list.
