/** Built-in offline Help Wiki articles (1–5 of 10). */
import type { HelpWikiArticle } from './types.ts';

/** Articles 1–5 covering onboarding, backups, workpaper recovery, client graph, and Ed25519 sign-off. */
export const HELP_ARTICLES_PART_1: readonly HelpWikiArticle[] = [
  {
    "id": "HW-01",
    "slug": "getting-started-business-presets",
    "title": "Getting Started & Choosing Your Business Preset",
    "category": "getting-started",
    "summary": "Choose between CPA Firm, Bookkeeping Firm, Construction / Job Costing, or Small Business presets during guided onboarding.",
    "keywords": [
      "onboarding",
      "preset",
      "cpa",
      "bookkeeping",
      "construction",
      "job-costing",
      "small-business",
      "setup"
    ],
    "bodyMarkdown": "# Getting Started & Choosing Your Business Preset\n\nOpen `/onboarding` or run `sa onboarding init --preset <id>` to configure your workspace without editing config files.\n\n## Available Presets\n- **CPA / Tax & Assurance Firm (`cpa_firm`)**: Uses Client / Engagement labels, enables CPA density, recommends Tax Export, Tax Prep, Time & Billing, and Payroll modules, and enforces the IRC §7216 disclosure gate.\n- **Full-Charge Bookkeeping Firm (`bookkeeping_firm`)**: Tuned for monthly bank reconciliations, AP/AR, payroll releases, and cryptographic period-close approvals.\n- **Construction & Job Costing (`construction_job_costing`)**: Uses Job / Project labels for WIP, retainage, subcontractor 1099s, and job-level cost tracking.\n- **Small Business / Solo Operator (`small_business`)**: Streamlined Guided view with bank intake, invoicing, and year-end CPA tax packets.\n\nAll onboarding choices are saved in plain JSON at `<dataDir>/onboarding.json` with zero registry keys or hardware lock-in."
  },
  {
    "id": "HW-02",
    "slug": "nightly-backups-hardware-recovery",
    "title": "Nightly Firm Backups & Drop-In Hardware Recovery (Zero DPAPI)",
    "category": "backup-recovery",
    "summary": "How plain folder storage, self-contained SQLite VACUUM INTO snapshots, and SHA-256 manifests let you recover on a brand-new PC.",
    "keywords": [
      "backup",
      "snapshot",
      "recovery",
      "dpapi",
      "vacuum",
      "ransomware",
      "hardware",
      "nightly",
      "restore"
    ],
    "bodyMarkdown": "# Nightly Firm Backups & Drop-In Hardware Recovery\n\nSovereign Accounting stores every client ledger, snapshot, and workpaper in a plain user-chosen folder with **zero Windows DPAPI, zero TPM, and zero machine-bound encryption**.\n\n## Why Zero DPAPI Matters\nIf a server or workstation dies overnight, you copy your plain data folder onto a fresh computer, open Sovereign Accounting, and every client ledger is immediately readable without recovering Windows user profiles or hardware keys.\n\n## Atomic Snapshots\nRun `sa backup snapshot` (or click **Create Atomic Snapshot** on `/firm`) before your nightly firm backup runs. Each snapshot uses SQLite `VACUUM INTO` to produce a single self-contained file verified via scratch copy and a SHA-256 manifest, so nightly backup agents never copy half-written WAL files."
  },
  {
    "id": "HW-03",
    "slug": "workpaper-revision-history-owner-trash",
    "title": "Restoring a Single Deleted or Ruined Workpaper (Owner Trash)",
    "category": "backup-recovery",
    "summary": "Every workpaper edit keeps an immutable SHA-256 revision, staff deletes go to owner-only Trash, and owners restore single files in one click.",
    "keywords": [
      "workpaper",
      "trash",
      "restore",
      "revision",
      "owner",
      "deleted",
      "file",
      "history"
    ],
    "bodyMarkdown": "# Restoring a Single Deleted or Ruined Workpaper\n\nAccidental deletions and overwritten spreadsheets happen every busy season. Sovereign Accounting versions every workpaper under `clients/<uuid>/workpapers/` with immutable SHA-256 revision snapshots.\n\n## Staff Soft-Delete & Owner-Only Restore\n- When a staff member deletes a file, it moves to **Owner Trash** rather than disappearing from disk.\n- Only an owner can permanently purge or restore a single file — either **in-place** (replacing the ruined copy) or **side-by-side** (restoring alongside the current file for comparison) without rolling back the entire firm.\n- Use the **Workpaper History & Owner Trash** card on `/firm` or `sa workpaper restore`."
  },
  {
    "id": "HW-04",
    "slug": "client-numbering-dependents-business-links",
    "title": "Flexible Client Numbering, Dependents & Multi-Tiered Business Links",
    "category": "firm-operations",
    "summary": "Keep messy legacy firm numbers (1234a, SMITH-1234), track QuickBooks/Drake aliases, and merge/unmerge dependents or K-1 hierarchies by tax year.",
    "keywords": [
      "client",
      "number",
      "dependent",
      "relationship",
      "merge",
      "unmerge",
      "k-1",
      "ownership",
      "alias",
      "graph"
    ],
    "bodyMarkdown": "# Flexible Client Numbering, Dependents & Business Links\n\nEvery client receives an immutable internal UUID while keeping your existing firm numbering scheme (`1234`, `1234a`, `1234-01`, `SMITH-1234`) and external software IDs (QuickBooks, Drake, UltraTax, Lacerte, Xero).\n\n## Date-Bounded Relationships\n- Link spouses, dependents, trusts, and multi-tiered S-Corp / Partnership K-1 ownership percentages with `effectiveFrom` and `effectiveTo` dates.\n- When a dependent grows up and files their own return (or a couple marries/divorces), end-date the old link without breaking prior tax-year history."
  },
  {
    "id": "HW-05",
    "slug": "cryptographic-preparer-signoff-key-rotation",
    "title": "Cryptographic Preparer Sign-Off & Key Rotation (Bookkeeping + Tax)",
    "category": "security-compliance",
    "summary": "Sign off bank reconciliations, period closes, payroll releases, and tax returns using portable Ed25519 keyfiles that survive dead PCs.",
    "keywords": [
      "signing",
      "ed25519",
      "preparer",
      "keyfile",
      "rotation",
      "ledger",
      "signoff",
      "period-close",
      "payroll"
    ],
    "bodyMarkdown": "# Cryptographic Preparer Sign-Off & Key Rotation\n\nSovereign Accounting and Sovereign Tax Prep share the exact same portable Ed25519 sign-off engine (`sovereign.preparer-key.v1`, `sovereign.signoff-record.v1`, `sovereign.signoff-ledger.v1`).\n\n## Supported Milestones\nSign off `bank_reconciliation`, `journal_batch_approval`, `period_close`, `financial_statement_approval`, `payroll_release`, `return_signoff`, and `efile_release`.\n\n## Dead-PC Safe Key Rotation\nPrivate keys are encrypted with your passphrase (`scrypt` + `AES-256-GCM`) and never touch disk in plaintext. Public keys remain in the append-only SHA-256 hash-chained ledger forever, so pre-revocation approvals keep verifying even after you rotate or replace a dead workstation.\nUse `sa sign keygen`, `sa sign record`, `sa sign rotate`, and `sa sign verify` or the **Preparer Sign-Off** card on `/firm`."
  }
] as const;
