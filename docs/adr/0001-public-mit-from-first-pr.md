# ADR 0001: Public under MIT from the first pull request

Status: accepted, Dec 12, 2026

## Context
The project should show, in the open, what an accounting tool looks like when agents do the mechanical work and people stay responsible. Its core is also meant to be copied into other applications, so the public repository is the master copy.

## Decision
The repository is public under the MIT license from its first pull request. Copyright: Tyler Tolbert. Nothing private goes in it: no client data, no personal financial data, no keys.

## Consequences
- A data guard (`scripts/data-guard.mjs`) runs in CI and fails on SSN, ITIN or EIN-shaped numbers and on any committed books database or document folder. A public repository gets no second chance on leaked data.
- Fixtures are synthetic only ("Example Widget Co. (SYNTHETIC)").
- Every dependency must have a license compatible with shipping MIT code. [pipeline.md](../pipeline.md) lists each planned one and the date it was checked.
