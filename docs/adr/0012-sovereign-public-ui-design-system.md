# ADR 0012: Standalone Zero-Dependency Public Sovereign UI Design System

Status: accepted, Dec 25, 2026.

## Context
`sovereign-accounting` and future public sibling apps (such as `sovereign-tax-prep`) require a
cohesive, QuickBooks-competitive, UI-first local interface suitable for non-technical users,
while preserving zero runtime dependencies, 100% offline operation, and complete code/asset
independence from any private software.

## Decision
1. Build a domain-agnostic design system under `src/ui/design-system/` exported via
   `sovereign-accounting/ui-kit`.
2. Author a crisp, crisp geometric **4-pointed Sovereign Crown** inline SVG emblem (two shorter outer points, two taller inner points, each topped with a gold orb, a centered floating gold teardrop/orb above the middle V, and a structured gold base band with 3 evenly spaced gold dots) and a restrained
   Sovereign palette (deep purples, blacks/obsidians, muted golds, and balanced greens) across
   both Light ledger and Dark obsidian themes.
3. Enforce strict architectural isolation: `src/ui/design-system/` imports nothing from
   `src/core/`, `src/firm/`, `src/export/`, or any other domain module.
4. Render all HTML primitives through a prototype-safe strict escaper (`escapeHtml`,
   `sanitizeHref`) with strict CSP compatibility (`script-src 'self'; style-src 'self'`).
5. Provide pure, zero-dep client utilities for safe recursive-descent inline arithmetic
   (never `eval`), QuickBooks date stepping, keyboard shortcut dispatch, and command-palette
   filtering.
