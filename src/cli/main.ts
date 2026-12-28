/**
 * The `sa` command. Each subcommand is a small function over the Books API; argument parsing,
 * error printing and exit codes are handled once, here.
 *
 * Exit codes: 0 success, 1 refused or verify failed, 2 usage error.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { Books } from '../core/books.ts';
import { SaError } from '../core/errors.ts';
import { buildExample } from '../example/widget-co.ts';
import { BILLING_HELP, STAR_LINKS_HELP, SUPPORT_INFO_HELP } from './cliStarLinks.ts';
import { COMMANDS, EXCHANGE_USAGE, ROUND5_NO_BOOKS, ROUND6_NO_BOOKS, ingestNoBooksCommand, suiteStatusNoBooksCommand } from './commands.ts';
import { verifyBundleNoBooks } from './bundleCli.ts';
import { uiNoBooksCommand } from './uiCli.ts';
import {
  checklistsListNoBooks,
  checklistsSignoffNoBooks,
  organizerGenerateNoBooks,
  organizerStatusNoBooks,
} from './organizerCli.ts';
import { ENTITY_PROFILE_HELP, entityProfileNoBooksCommand, licenseNoBooksCommand, proformaImportNoBooks, restoreBackupNoBooks, verifyBackupNoBooks } from './firmCli.ts';
import { json, UsageError, type Ctx, type Io } from './context.ts';

export { UsageError, type Io } from './context.ts';

const OPTIONS = {
  books: { type: 'string', default: 'books.sqlite' },
  json: { type: 'boolean', default: false },
  help: { type: 'boolean', short: 'h', default: false },
  as: { type: 'string' },
  name: { type: 'string' },
  kind: { type: 'string' },
  class: { type: 'string' },
  normal: { type: 'string' },
  provenance: { type: 'string' },
  role: { type: 'string' },
  statement: { type: 'string' },
  key: { type: 'string' },
  'public-key': { type: 'string' },
  'public-key-file': { type: 'string' },
  'key-file': { type: 'string' },
  'as-of': { type: 'string' },
  account: { type: 'string' },
  from: { type: 'string' },
  to: { type: 'string' },
  date: { type: 'string' },
  memo: { type: 'string' },
  head: { type: 'string' },
  seed: { type: 'string' },
  all: { type: 'boolean', default: false },
  posted: { type: 'boolean', default: false },
  csv: { type: 'boolean', default: false },
  'bank-account': { type: 'string' },
  'offset-account': { type: 'string' },
  profile: { type: 'string' },
  'date-format': { type: 'string' }, 'card-sign': { type: 'string' },
  format: { type: 'string' },
  type: { type: 'string' },
  entity: { type: 'string' },
  'tax-year': { type: 'string' },
  out: { type: 'string' },
  'cash-basis': { type: 'boolean', default: false },
  'opening-cash': { type: 'string' },
  'high-value': { type: 'string' },
  'intake-dir': { type: 'string' },
  'staging-dir': { type: 'string' },
  instructions: { type: 'string' },
  port: { type: 'string' },
  item: { type: 'string' },
  answer: { type: 'string' },
  dir: { type: 'string' },
  open: { type: 'boolean', default: false },
  'debug-log': { type: 'string' },
  limit: { type: 'string' },
  hops: { type: 'string' },
  'node-type': { type: 'string' },
  'edge-type': { type: 'string' },
  rationale: { type: 'string' },
  reviewer: { type: 'string' },
  notes: { type: 'string' },
  approve: { type: 'string' },
  reject: { type: 'string' },
  lenses: { type: 'string' },
  overall: { type: 'string' },
  performance: { type: 'string' },
  trivial: { type: 'string' },
  'prior-year': { type: 'string' },
  year: { type: 'string' },
  through: { type: 'string' },
  'prior-re': { type: 'string' },
  'net-income': { type: 'string' },
  'data-dir': { type: 'string' },
  retention: { type: 'string' },
  overwrite: { type: 'boolean', default: false },
  file: { type: 'string' },
  note: { type: 'string' },
  mode: { type: 'string' },
  version: { type: 'string' },
  alias: { type: 'string' },
  pct: { type: 'string' },
  distributions: { type: 'string' },
  'prior-adj': { type: 'string' },
  'current-re': { type: 'string' },
  provider: { type: 'string' },
  principal: { type: 'string' },
  'rate-bps': { type: 'string' },
  months: { type: 'string' },
  start: { type: 'string' },
  escrow: { type: 'string' },
  shareholder: { type: 'string' },
  'stock-basis': { type: 'string' },
  'debt-basis': { type: 'string' },
  'debt-face': { type: 'string' },
  income: { type: 'string' },
  nondeductible: { type: 'string' },
  losses: { type: 'string' },
  source: { type: 'string' },
  worker: { type: 'string' },
  run: { type: 'string' },
  quarter: { type: 'string' },
  'idempotency-key': { type: 'string' },
  'pay-type': { type: 'string' },
  frequency: { type: 'string' },
  'filing-status': { type: 'string' },
  rate: { type: 'string' },
  'tin-last4': { type: 'string' },
  'state-rate-bps': { type: 'string' },
  'pre-tax': { type: 'string' },
  'post-tax': { type: 'string' },
  'extra-wh': { type: 'string' },
  w9: { type: 'boolean', default: false },
  hours: { type: 'string' },
  overtime: { type: 'string' },
  bonus: { type: 'string' },
  reimbursement: { type: 'string' },
  'period-start': { type: 'string' },
  'period-end': { type: 'string' },
  passphrase: { type: 'string' },
  'previous-passphrase': { type: 'string' },
  'previous-key': { type: 'string' },
  ptin: { type: 'string' },
  milestone: { type: 'string' },
  client: { type: 'string' },
  target: { type: 'string' },
  'target-sha256': { type: 'string' },
  period: { type: 'string' },
  reason: { type: 'string' },
  preset: { type: 'string' },
  'backup-dir': { type: 'string' },
  'signing-key-id': { type: 'string' },
  'ack-7216': { type: 'boolean', default: false },
  'archive-dir': { type: 'string' },
  pattern: { type: 'string' },
  downstream: { type: 'string' },
  'expires-at': { type: 'string' },
  revoke: { type: 'boolean', default: false },
  tier: { type: 'string' },
  assigned: { type: 'string' },
  seat: { type: 'string' },
  request: { type: 'string' },
  decision: { type: 'string' },
  scope: { type: 'string' },
  ein: { type: 'string' },
  address: { type: 'string' },
  'entity-type': { type: 'string' },
  'fiscal-year-end': { type: 'string' },
  'legal-name': { type: 'string' },
  street: { type: 'string' },
  city: { type: 'string' },
  state: { type: 'string' },
  zip: { type: 'string' },
  phone: { type: 'string' },
  email: { type: 'string' },
  'preserve-pl': { type: 'boolean', default: false },
  'entity-profile': { type: 'string' }, once: { type: 'boolean', default: false },
  're-account': { type: 'string' },
  'confirm-backdate': { type: 'boolean', default: false },
  'strict-dates': { type: 'boolean', default: false },
  lock: { type: 'boolean', default: false },
} as const;

/** Full CLI usage text shown by `sa --help`. */
export const USAGE = `sovereign-accounting (sa): bookkeeping where agents propose, code checks and people sign.

Usage: sa <command> [options]          (all commands take --books FILE, default ./books.sqlite, and --json)

Start
  init --name "Business name"            create a new books file (sources/ is made when you add a file)
  example <folder> [--seed N]            build the made-up Example Widget Co. books to explore
  status                                 counts and the current chain head

People, agents and accounts
  actor add <handle> --kind human|agent|code --name "Display name" [--public-key FILE]
  actors
  account add <number> <name> --class A|L|E|R|X [--normal D|C] --as <handle>
  accounts

Source documents
  source add <file> --as <handle> [--provenance client|firm|third_party|agent_derived]
  sources

Intake (bank and card CSVs, PDFs, receipt images)
  intake <file|folder> --as <handle> [--bank-account N --offset-account N]
         [--profile ID] [--date-format mdy|dmy|ymd] [--tax-year YYYY] [--card-sign auto|charge-negative|charge-positive] [--provenance ...]
                                         store each file read-only (exact duplicates are skipped);
                                         with both accounts, each CSV or credit-card PDF row becomes a PROPOSED entry
                                         profiles: chase-checking, chase-card, bofa-checking, bofa-card,
                                         wells-fargo, capital-one-card, capital-one-360, generic
                                         --tax-year keeps txn_date in that year; --card-sign overrides card charge-sign detection

Entries
  propose <entry.json> --as <handle>     any actor, including an agent, may propose
  proposals list [--all | --posted] [--csv]
                                         --csv writes spreadsheet-safe CSV (formulas neutralised)
  proposals show <N>                     the entry, its citations with file hash and line, sign-offs
  show <ref>                             proposal:N, je:N, src:S-0001, acct:1000, tb:2025-12-31
  sign <proposal:N | tb:DATE> --as <human> --role approver|reviewer|preparer --statement "..." [--key FILE]
                                         humans only, typed in a terminal
  post <proposal-number> --as <human>    needs a human approver sign-off on that proposal
  reverse <entry-number> --date YYYY-MM-DD --as <handle> [--memo "..."]
                                         proposes an entry that undoes a posted one
  lock [--year YYYY | --through YYYY-MM-DD] --as <human> --reason "..."
                                         Prior-Year Hard Lock: close books through a fiscal year or cutoff
  lock status                            show whether a period lock is in force
  close-year --through YYYY-MM-DD --as <human> --reason "..."
                                         one-click year-end close for any fiscal date; never auto-runs on Jan 1
  close-exceptions                       CPA prior-period and close exception report
  import-aje-v1 <file> --as <handle> --source S-0001
                                         import sovereign.accounting.aje.v1 packets from workpapers

Feedback
  feedback [--bug | --feature] [--title T --message M] [--error-file F] [--out F] [--no-open]
                                         draft a bug report or feature request with financial details,
                                         keys and home paths removed; you submit it on GitHub yourself

Updates
  check-update [--apply] [--dry-run] [--json] ask npm once whether a newer version is published
                                             (manual only; --apply upgrades global installs)
  update [--dry-run] [--json]                opt-in upgrade for global installs (never mutates local)

Support
  ${SUPPORT_INFO_HELP.trim()}
  ${BILLING_HELP.trim()}
  license [status|activate|deactivate]     Offline SOV1 license status, activation, and deactivation
  entity-profile [show|write|init]        Canonical sovereign.entity-profile.v1 helpers
                                         init flags: --file/--out PATH --legal-name NAME --entity-type TYPE
                                         --ein EIN --address TEXT --street --city --state --zip --phone --email
  recode [list|ID] [--account N] [--pattern TEXT] --as HANDLE
                                         list or recode suspense items; never posts (sign on a TTY, then post)
  tax-handoff [--tax-year YYYY] [--out FILE] [--entity-profile PATH]
                                         canonical sovereign.tax-handoff.v1 JSON for Tax Prep / Workpapers
                                         embeds entityType, ein, and address from --entity-profile or a sibling profile


  --version, -v                              print the version and exit

Reports and checks
  tb [--as-of DATE]                      trial balance
  gl [--account N] [--from DATE] [--to DATE]
                                         general ledger
  export --format FMT --type DOC [--kind K] [--from DATE] [--to DATE] [--as-of DATE] [--out FILE]
                                         export AJEs, COA, TB, or TaxSummaryJson
                                         formats: qbd-iif, qbo-csv, xero-csv, wave-csv, freshbooks-csv, generic-csv, tax-summary-json
  verify [--head HASH]                   check the chain, every table, every rule and every source file
  templates list|apply <id> --as <h>     list or apply personal/business/firm COA templates
  statements [--type T] [--as-of DATE]   income, balance, six-col, cashflow [--cash-basis] [--format json|text]
  reconcile <file.json> [--type T]       statement reconciliation or carryforward parity check
  review-queue [--high-value CENTS]      risk-triaged proposals waiting for human review
  backup --out DIR | verify-backup DIR | restore DIR --out TARGET
  proforma export|import|rollforward     sovereign.proforma.v1 SALY rollforward & CSV import
  lens-compare [--as-of D] [--lenses L]  multi-book Book/Tax/Bank-Covenant comparison & M-1/M-3 bridge
  covenant-sim <scenarios.json>          FP&A election & loan covenant DSCR/Leverage simulator
  assurance-init --profile P [--overall] initialize AR-C 80 / AR-C 90 / AU-C assurance profile
  sum-report [--tax-year YYYY]           AU-C 450 Summary of Uncorrected Misstatements (SUM)
  mcp-serve [--intake-dir D] [--staging-dir D]  airgapped stdio JSON-RPC 2.0 MCP server
  view [--port N] [--as-of DATE] [--out FILE]   interactive loopback workspace, or static HTML export with --out
  ui [--port N] [--dir WORKSPACE] [--once]    interactive loopback workspace (same UI as sa view)
  xlsx-export --out FILE | xlsx-diff FILE [--as H]  OOXML .xlsx edit round-trip (generates proposals)
  ingest <file> | search <query> | suite-status  universal file intake, binder search, suite status
  kg-search | kg-neighbors | kg-verify | kg-rebuild | kg-promote  per-client Knowledge Graph (ADR 0016)
  payroll add-worker|list-workers|run|post|stub|worksheet         local W-2/1099 payroll, stubs & 941/940/W-2/1099 worksheets
  migrate preview|import <file> --source qbo-iif|qbo-csv|xero-csv|wave-csv|trial-balance [--preserve-pl]
                                         zero-re-key accounting migration importers (idempotent)
                                         trial-balance keeps client account codes/names and closes prior-year P&L on FY start

Portable Exchange (v1.0 client-to-CPA handoff & AJE return)
  exchange export-handoff --out FILE [--year YYYY] [--date YYYY-MM-DD] [--entity NAME]
  exchange import-handoff <handoff.json> [--out FILE] [--json]
  exchange export-aje <ajes.json> --out FILE [--year YYYY] [--date YYYY-MM-DD]
  exchange import-aje <aje-return.json> [--file EXISTING.json] [--client CLIENT.json] [--out FILE] [--json]
`;

/**
 * The usage text. It gains the Star/Feedback links only for an explicit --help from a person at a
 * terminal (io.starLinks); the bare "sa" usage error stays as it was.
 */
function helpText(explicitHelp: boolean, io: Io): string {
  return explicitHelp && io.starLinks === true ? USAGE + STAR_LINKS_HELP : USAGE;
}

interface ResolvedCommand {
  readonly name: string;
  readonly command: (c: Ctx) => number | Promise<number>;
  readonly args: string[];
  readonly values: Ctx['opts'];
  readonly io: Io;
}

function resolveCommand(positionals: readonly string[]): { name: string; command: (c: Ctx) => number | Promise<number>; args: string[] } | null {
  const [first = '', second = ''] = positionals;
  const twoWord = `${first} ${second}`;
  const name = Object.hasOwn(COMMANDS, twoWord) ? twoWord : first;
  const command = Object.hasOwn(COMMANDS, name) ? COMMANDS[name] : undefined;
  if (command === undefined) return null;
  return { name, command, args: positionals.slice(name.split(' ').length) };
}

function handleCommandError(err: unknown, useJson: boolean, io: Io): number {
  if (err instanceof SaError) {
    io.err(useJson ? json({ error: err.code, message: err.message }) : `refused: ${err.message}`);
    return 1;
  }
  if (err instanceof UsageError) {
    io.err(`${err.message}\n\n${USAGE}`);
    return 2;
  }
  throw err;
}

function parseCliArgs(argv: readonly string[], io: Io): { values: Ctx['opts']; positionals: string[] } | null {
  try {
    const parsed = parseArgs({ args: [...argv], options: OPTIONS, allowPositionals: true, strict: true });
    return { values: parsed.values, positionals: parsed.positionals };
  } catch (err) {
    const usage = argv[0] === 'exchange' ? EXCHANGE_USAGE : USAGE;
    io.err(`${(err as Error).message}\n\n${usage}`);
    return null;
  }
}

function maybeShowHelp(explicitHelp: boolean, positionals: readonly string[], io: Io): number | null {
  if (!explicitHelp && positionals.length > 0) return null;
  if (explicitHelp && positionals[0] === 'entity-profile') {
    io.out(ENTITY_PROFILE_HELP);
    return 0;
  }
  io.out(helpText(explicitHelp, io));
  return positionals.length === 0 && !explicitHelp ? 2 : 0;
}

/** Executes the `sa` CLI with parsed arguments and injectable terminal I/O. */
export async function main(argv: readonly string[], io: Io): Promise<number> {
  const parsed = parseCliArgs(argv, io);
  if (parsed === null) return 2;
  const { values, positionals } = parsed;
  const helpCode = maybeShowHelp(values.help === true, positionals, io);
  if (helpCode !== null) return helpCode;
  const resolved = resolveCommand(positionals);
  if (resolved === null) {
    io.err(`unknown command: ${positionals[0] ?? ''}\n\n${USAGE}`);
    return 2;
  }
  try {
    return await runCommand({ ...resolved, values, io });
  } catch (err) {
    return handleCommandError(err, values.json, io);
  }
}

function runInit(booksPath: string, values: Ctx['opts'], io: Io): number {
  const businessName = values.name;
  if (typeof businessName !== 'string') throw new UsageError('init needs --name "Business name"');
  const books = Books.create(booksPath, { name: businessName });
  books.close();
  io.out(values.json ? json({ created: booksPath }) : `Created ${booksPath}\nNext: sa actor add <your-handle> --kind human --name "Your Name"`);
  return 0;
}

function runExample(args: readonly string[], values: Ctx['opts'], io: Io): number {
  const folder = args[0];
  if (folder === undefined) throw new UsageError('example needs a folder name');
  const seed = values.seed;
  const s = buildExample(folder, typeof seed === 'string' ? { seed: seedNumber(seed) } : {});
  io.out(values.json ? json(s) : `Built Example Widget Co. (SYNTHETIC) in ${folder}
  ${s.sources} source documents, ${s.posted} posted entries, ${s.open} proposals waiting for a human
Next: cd ${folder} && sa proposals`);
  return 0;
}

type NoBooksHandler = (args: readonly string[], opts: Ctx['opts'], io: Io) => number | Promise<number>;

const NO_BOOKS_COMMANDS: ReadonlyMap<string, NoBooksHandler> = new Map<string, NoBooksHandler>([
  ['verify-backup', verifyBackupNoBooks],
  ['restore', restoreBackupNoBooks],
  ['proforma import', proformaImportNoBooks],
  ['verify-bundle', verifyBundleNoBooks],
  ['organizer generate', organizerGenerateNoBooks],
  ['organizer status', organizerStatusNoBooks],
  ['checklists list', checklistsListNoBooks],
  ['checklists signoff', checklistsSignoffNoBooks],
  ['ui', uiNoBooksCommand],
  ['license', licenseNoBooksCommand],
  ['entity-profile', entityProfileNoBooksCommand],
  ['ingest', ingestNoBooksCommand],
  ['suite-status', suiteStatusNoBooksCommand],
  ...ROUND5_NO_BOOKS,
  ...ROUND6_NO_BOOKS,
]);

async function runCommand(req: ResolvedCommand): Promise<number> {
  const booksPath = resolve(req.values.books);
  if (req.name === 'init') return runInit(booksPath, req.values, req.io);
  if (req.name === 'example') return runExample(req.args, req.values, req.io);
  const noBooks = NO_BOOKS_COMMANDS.get(req.name);
  if (noBooks !== undefined) return noBooks(req.args, req.values, req.io);
  const books = Books.open(booksPath);
  try {
    return await req.command({
      books,
      args: req.args,
      opts: req.values,
      io: req.io,
      readFile: (p) => readFileSync(p, 'utf8'),
    });
  } finally {
    books.close();
  }
}

function seedNumber(s: string): number {
  if (!/^[0-9]{1,9}$/.test(s)) throw new UsageError('--seed must be a whole number');
  return Number(s);
}
