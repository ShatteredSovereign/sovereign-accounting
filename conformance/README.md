# Conformance Suite

Versioned, cross-language JSON conformance vectors for `sovereign-accounting`.

Any implementation in TypeScript, Python, Rust, or Go can run these vectors to verify parity on RFC 8785 canonical JSON, integer-cent money parsing/formatting, reference formatting, bank CSV parsing, double-entry trial balance, and hostile-input rejection.

## Layout

- `manifest.json`: suite metadata (`conformanceVersion: "1.0"`) and ordered list of cases (`happy`, `edge`, `hostile`).
- `cases/<id>/input.json`: deterministic, 100% synthetic input payload.
- `cases/<id>/expected.json`: canonical expected JSON output.

## Operations

- `canonical_json`: runs RFC 8785 `canonicalize(value)` and compares the exact serialized string.
- `money`: parses each string in `inputs` with `parseMoney` (expecting either `{ ok: true, cents, formatted }` or `{ ok: false, code }`). Integer cents are serialized as decimal strings in JSON to avoid IEEE-754 precision loss above `2^53`.
- `refs`: parses each string in `inputs` with `parseRef` and round-trips through `formatRef`.
- `bank_csv`: parses `csv` (UTF-8) with `parseBankCsv` and compares `profile`, `rows` (with `amountCents` as decimal strings), `skipped`, and `checks`, or `{ ok: false, code }` on strict rejection.
- `bank_dates`: parses each `[text, order]` pair with `parseBankDate` and runs `inferDateOrder(samples)`.
- `books_trial_balance`: creates a fresh temporary ledger with deterministic clock, registers actors/accounts/source, proposes/approves/posts entries, and compares the resulting `trialBalance` (with bigint cents as decimal strings) and `verify` report, or `{ ok: false, code }` when posting is rejected.

## Canonical JSON Rules

- UTF-8 encoded, 2-space indentation, trailing newline.
- Integer cents (`bigint`) are serialized as base-10 strings.
- Zero PII, zero SSN/EIN patterns, zero wall-clock timestamps, zero machine-specific paths.
