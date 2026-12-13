# ADR 0008: Human edits flow back through change sets, never as overwrites

Status: proposed, Dec 12, 2026. To be settled before P3 builds it.

## Context
People must be able to change a spreadsheet directly, in a browser or in real Excel, and export it. The books are append-only and hash-chained, and only humans sign. A workbook edit must not break either.

## Decision
A workbook is a projection of the books. An edit becomes a **change set**: an attributed, hashed record of what was different from what the code generated. Nothing is applied until a human signs it.

1. **Generate.** Each workbook export records a generation (books head hash, template version) and a snapshot of every cell: sheet, cell, kind (`input`, `derived`, `label`), value, formula, reference, row key. A very-hidden `_meta` sheet carries the generation id. Only input cells and entry-proposal rows are unlocked. Sheet protection has no password; it is a guardrail, not security.
2. **Edit** in Excel, LibreOffice, GridCraft or the browser editor.
3. **Import.** The file itself is stored as a source document (so the exact edited bytes are kept). Code diffs it against the stored snapshot, not against the current books.
4. **Classify each difference.**
   | Difference | Result |
   |---|---|
   | Input cell changed (category, note, matched receipt) | proposal: a superseding classification or an annotation |
   | New row in an entry-proposal region | proposal: a journal entry, kind `adjusting`; must balance or it is rejected with the reason |
   | Derived or formula cell changed | not applied; recorded as a finding; the user is told to propose an adjusting entry instead |
   | Row deleted or sheet removed | not applied; recorded as a finding; nothing in the books is ever deleted |
   | Row key not found, or no `_meta` sheet | treated as a foreign file: kept as a source document, manual mapping only |
5. **Identity.** The change set records the importing person and, separately, the file's "last modified by" property, marked as claimed and untrusted.
6. **Conflicts.** A proposal carries the version hash of the row it changes. If that row changed since the snapshot, the proposal is marked conflicted and is not applied.
7. **Review and sign.** The viewer shows the diff. A human signs the change set's diff hash. Only then does code append the resulting rows and entries.
8. **The browser editor** stages edits and submits them through the same diff engine. There is one code path.
9. **The next export** regenerates from the books. Earlier generations stay in the history by hash.

## Consequences
- People can sort, filter and add their own columns in Excel. Those never reach the books, and the bundle says so.
- Formulas in a workbook are for the reader. Code computes the numbers. A test will recalculate every workbook in LibreOffice headless and compare the results to the books.
- Honest limit: a badly damaged file can only be kept as a source document. The books are unchanged.
