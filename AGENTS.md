# Notes for agents and contributors who change this repository

This file is for anyone (person or coding agent) building sovereign-accounting itself. Agents that *use* the tool to keep books follow [docs/agent-instructions.md](docs/agent-instructions.md) instead.

## How changes land
- Work on a feature branch and open a draft pull request. Never push to `main`, never force-push, never skip hooks.
- Stage specific paths only (no `git add -A`), so a stray books file or document cannot slip in.
- A change is ready only when `npm run verify` passes locally, CI is green on Linux, macOS and Windows, and the README steps have been followed literally against a packed tarball (`npm pack`, install it in an empty folder, run the commands).
- Two people or agents never edit the same files at the same time. Split work so the files do not overlap.
- No merge, tag, release, version bump or npm publish without the maintainer's explicit OK.

## Rules for the code
- The core (`src/core`) has **zero runtime dependencies**. Node built-ins only. Anything that needs a package lives in a separate package (from P1 on).
- Money is bigint cents in the API and INTEGER in SQLite. No floats anywhere near an amount; lint blocks decimal literals, `parseFloat` and `toFixed` in the money modules.
- Nothing is ever updated or deleted. A new fact is a journal event plus the rows it creates, written by `applyEvent` so `verify` can replay it.
- A released migration is never edited; add a new one.
- Deep modules, small interfaces. Comments explain why, not what. Complexity limit 15, 100 lines per function, 1,000 lines per file.
- Every behavior gets a test, including the attack or bug that motivated it. Integrity features get a red-team test that tries to get around them.

## Data
- Synthetic data only. Placeholder names, no real identifiers. `npm run data-guard` fails on SSN, ITIN or EIN-shaped numbers and on books databases or document folders.
- Never commit `*.sqlite`, `sources/`, `clients/`, `engagements/`, `inbox/`, `work/` or `bundles/`.
