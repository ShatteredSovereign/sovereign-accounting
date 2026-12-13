# ADR 0002: The name is sovereign-accounting

Status: accepted, Dec 12, 2026

## Context
An earlier draft used `sovereign-workpapers`. The tool starts with bookkeeping and grows into work papers, so a broader name fits.

## Decision
Repository and package: `sovereign-accounting`. The command is `sovereign-accounting`, with the short alias `sa`.

## Consequences
- P0 ships as one package. When the first part with runtime dependencies arrives (intake, P1), the packages split into `@sovereign-accounting/*` and the core stays dependency-free.
- The name does not promise tax preparation. ADR 0007 says why.
