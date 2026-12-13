# ADR 0006: The core is built to be vendored, with an MCP server and an embeddable viewer

Status: accepted, Dec 12, 2026

## Context
The author will copy (vendor) the core into his own desktop application, and others may do the same. The public repository is the master copy; host applications layer their own integration on top and sync the core from here.

## Decision
1. **The core has zero runtime dependencies** and a small public API (`sovereign-accounting/core`). A host pins a version and checks for drift byte for byte.
2. **The MCP server** (P1) is the agent surface. It runs on its own in any MCP client, or registers inside a host as a tool provider. It exposes no sign, approve or post tool.
3. **The viewer** (P2) is a local web app that a host can embed, so every place the books are shown uses one code base.
4. Books live in their own SQLite files, one per set of books. A host never moves them into its own database.

## Consequences
- The public repository ships a standalone CLI and (later) viewer, so the tool is useful without any host.
- Nothing host-specific goes in this repository.
