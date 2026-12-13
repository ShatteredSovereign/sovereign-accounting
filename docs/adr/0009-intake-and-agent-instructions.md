# ADR 0009: Intake pipeline and shipped agent instructions

Status: proposed, Dec 12, 2026. To be settled before P1 builds it.

## Context
Individuals and accounting firms will drop files on an agent: QuickBooks PDF reports, receipts, bank CSVs. The agent must follow the same rules whatever model it is.

## Decision
1. **One intake path.** Drop zone or watch folder, then file-type detection, sha-256, duplicate check, read-only content-addressed storage, classification, extraction and proposals. Each step writes a journal event. Details in [pipeline.md](../pipeline.md) section 1.
2. **Source files are never altered.** The original is copied into `sources/`, made read-only, and referenced by hash. (Built in P0.)
3. **Deterministic classification wins.** Fingerprint rules decide the document kind. An agent's classification is recorded as a proposal. If they disagree, a human decides.
4. **Extractors, in order:** QuickBooks report PDFs (text layer, positions), bank and card CSVs, receipts (OCR). Each extractor checks its own output against the document's printed totals and flags what it could not check.
5. **Citations are enforced.** A proposal without a citation is rejected by code (built in P0). A quote must appear on the cited page (built in P0 for text sources; PDFs need P1 text extraction).
6. **Agent instructions ship in the repository** from one master text, [agent-instructions.md](../agent-instructions.md). A build step will generate the skill file and the MCP server's instructions from it, and a test will fail if they differ.
7. **Multi-client convention.** A practice folder holds clients, each holding engagements, each holding one `books.sqlite`.

## Consequences
- OCR default: tesseract.js (Apache-2.0), local, no data leaves the machine.
- QuickBooks PDF support will be built on synthetic look-alikes until real redacted samples exist. The README will say so.
- An agent that ignores the instructions still cannot sign, post, edit a source or break the chain, because those are blocked in code.
