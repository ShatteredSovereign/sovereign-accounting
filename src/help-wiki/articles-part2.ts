/** Built-in offline Help Wiki articles (6–10 of 10). */
import type { HelpWikiArticle } from './types.ts';

/** Articles 6–10 covering BYOK AI, IRC §7216 gate, printer alignment, legacy archive mapping, and tax handoff. */
export const HELP_ARTICLES_PART_2: readonly HelpWikiArticle[] = [
  {
    "id": "HW-06",
    "slug": "byok-ai-routing-cost-tracking-ollama",
    "title": "BYOK AI Routing, Cost Tracking & Local-Only Ollama Setup",
    "category": "ai-privacy",
    "summary": "Route routine accounting chat to local Ollama for $0 cloud egress, or configure tiered BYOK cloud providers with hard spend caps.",
    "keywords": [
      "byok",
      "ai",
      "ollama",
      "local",
      "cost",
      "routing",
      "budget",
      "openai",
      "anthropic",
      "xai"
    ],
    "bodyMarkdown": "# BYOK AI Routing, Cost Tracking & Local-Only Ollama Setup\n\nSovereign Accounting lets you bring your own API keys (OpenAI, Anthropic, xAI, Google, OpenRouter) or run 100% offline with **Ollama** on localhost.\n\n## Zero-Egress Local Mode\nSelect `ollama` or `local` in **Backup & Settings** to keep every prompt and client archive query on your own hardware with zero cloud cost and zero external transmission.\n\n## Spend Caps & Cost Ledger\nEvery cloud BYOK call is logged to a local cost ledger with per-call token estimates and fail-closed monthly budget limits."
  },
  {
    "id": "HW-07",
    "slug": "irc-7216-cloud-ai-archive-gate",
    "title": "IRC §7216 Compliance & Why Cloud AI Is Blocked on Unconsented Archives",
    "category": "ai-privacy",
    "summary": "Understand why Sovereign Accounting blocks cloud BYOK AI from reading client archives unless firm disclosure and per-client §7216 consent are active.",
    "keywords": [
      "7216",
      "irc",
      "consent",
      "cloud",
      "archive",
      "compliance",
      "openrouter",
      "disclosure",
      "privacy"
    ],
    "bodyMarkdown": "# IRC §7216 Compliance & Cloud-AI Archive Gate\n\nUnder **IRC §7216**, tax return preparers face civil and criminal penalties for disclosing tax return information to a third-party cloud service without explicit written taxpayer consent.\n\n## Fail-Closed Enforcement\n- **Local / Ollama (`local`, `ollama`)**: Always permitted on mapped read-only client archives with zero cloud egress.\n- **Cloud BYOK (`openai`, `anthropic`, `xai`, `google`, `openrouter`, or any non-local provider)**: Blocked fail-closed unless (1) your firm acknowledged the §7216 disclosure in `/onboarding` AND (2) the specific client UUID has an active, non-revoked, non-expired §7216 written consent naming that exact provider.\n- **OpenRouter rule**: Wildcard or omitted downstream providers are rejected fail-closed — the consent must name the exact downstream model provider."
  },
  {
    "id": "HW-08",
    "slug": "check-stock-w2-1099-printer-alignment",
    "title": "Check-Stock, W-2 & 1099 Printer Alignment Calibration",
    "category": "printing-exports",
    "summary": "Dial in millimeter X/Y offsets for QuickBooks-compatible check stock, W-2s, and 1099 forms using printable alignment grids.",
    "keywords": [
      "printer",
      "alignment",
      "calibration",
      "check",
      "w-2",
      "1099",
      "offset",
      "millimeter"
    ],
    "bodyMarkdown": "# Check-Stock, W-2 & 1099 Printer Alignment Calibration\n\nDifferent office laser printers shift margins by 1–4 mm. Use the **Printer Calibration** card in **Backup & Settings** to print a 10 mm calibration grid on plain paper before feeding expensive pre-printed check stock or IRS forms.\n\n## Saving Per-Form Profiles\nMeasure the horizontal (X) and vertical (Y) shift in millimeters, save a profile per printer + form type (`check-top`, `check-middle`, `w2`, `1099-nec`), and re-test on plain paper held over the form against a light."
  },
  {
    "id": "HW-09",
    "slug": "legacy-archive-folder-mapping-ambiguity",
    "title": "Legacy Archive Folder Mapping & Ambiguity Resolution",
    "category": "firm-operations",
    "summary": "Map messy legacy file-server folders read-only to your client graph while surfacing ambiguous or unmatched folders instead of guessing.",
    "keywords": [
      "archive",
      "folder",
      "mapping",
      "ambiguous",
      "legacy",
      "read-only",
      "symlink",
      "pattern"
    ],
    "bodyMarkdown": "# Legacy Archive Folder Mapping & Ambiguity Resolution\n\nPoint `/onboarding` (or `sa onboarding map-archive <dir>`) at your firm’s existing client folder tree. Sovereign Accounting scans it **strictly read-only**, refuses symlinks and path escapes, and never renames or moves legacy files.\n\n## No Silent Guessing\n- Folders matching exactly one client number or external alias appear under **Matched**.\n- Folders matching two or more clients are flagged under **Ambiguous** so a human resolves them explicitly.\n- Unrecognized folders appear under **Unmatched**; you can supply a custom capture-group pattern (e.g. `^(\\d{4}[A-Z]?)`) to tighten matching."
  },
  {
    "id": "HW-10",
    "slug": "tax-handoff-multi-module-suite-architecture",
    "title": "Tax Handoff & Multi-Module Suite Architecture",
    "category": "printing-exports",
    "summary": "How Sovereign Accounting exports deterministic tax packets, imports GL batches, and connects to Sovereign Tax Prep and Time & Billing.",
    "keywords": [
      "tax",
      "handoff",
      "suite",
      "module",
      "export",
      "gl-batch",
      "sovereign",
      "mef",
      "bundle"
    ],
    "bodyMarkdown": "# Tax Handoff & Multi-Module Suite Architecture\n\nSovereign Accounting is the core double-entry ledger at the center of the Sovereign Suite. Optional modules (`tax-export`, `tax-prep`, `time-billing`, `local-payroll`) toggle cleanly on `/modules`.\n\n## Deterministic Handoffs\n- Export `tax-summary-json`, QuickBooks IIF/CSV, Xero/Wave CSV, or tamper-evident audit bundles from `/reports` and `/firm`.\n- Import idempotent `sovereign.gl-batch.v1` batches from payroll or job-costing modules without double-posting.\n- Sign off year-end financials and tax returns with the same portable Ed25519 preparer key across both apps."
  }
] as const;
