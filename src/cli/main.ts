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
import { STAR_LINKS_HELP } from './cliStarLinks.ts';
import { COMMANDS, type Ctx } from './commands.ts';
import { json } from './format.ts';

export interface Io {
  out(text: string): void;
  err(text: string): void;
  /** True only when both stdin and stdout are a terminal a person is typing into. */
  readonly interactive: boolean;
  prompt(question: string): Promise<string>;
  /** True only when a person asked for help in a terminal outside CI; adds the Star/Feedback links to --help. Absent means no links. */
  readonly starLinks?: boolean;
}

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
  'date-format': { type: 'string' },
} as const;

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
         [--profile ID] [--date-format mdy|dmy|ymd] [--provenance ...]
                                         store each file read-only (exact duplicates are skipped);
                                         with both accounts, each CSV row becomes a PROPOSED entry
                                         profiles: chase-checking, chase-card, bofa-checking, bofa-card,
                                         wells-fargo, capital-one-card, capital-one-360, generic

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

Feedback
  feedback [--bug | --feature] [--title T --message M] [--error-file F] [--out F] [--no-open]
                                         draft a bug report or feature request with financial details,
                                         keys and home paths removed; you submit it on GitHub yourself

Updates
  check-update [--json]                      ask npm once whether a newer version is published
                                             (manual only; nothing checks on its own)

  --version, -v                              print the version and exit

Reports and checks
  tb [--as-of DATE]                      trial balance
  gl [--account N] [--from DATE] [--to DATE]
                                         general ledger
  verify [--head HASH]                   check the chain, every table, every rule and every source file
`;

/**
 * The usage text. It gains the Star/Feedback links only for an explicit --help from a person at a
 * terminal (io.starLinks); the bare "sa" usage error stays as it was.
 */
function helpText(explicitHelp: boolean, io: Io): string {
  return explicitHelp && io.starLinks === true ? USAGE + STAR_LINKS_HELP : USAGE;
}

export async function main(argv: readonly string[], io: Io): Promise<number> {
  let parsed;
  try {
    parsed = parseArgs({ args: [...argv], options: OPTIONS, allowPositionals: true, strict: true });
  } catch (err) {
    io.err(`${(err as Error).message}\n\n${USAGE}`);
    return 2;
  }
  const { values, positionals } = parsed;
  if (values.help || positionals.length === 0) {
    io.out(helpText(values.help, io));
    return positionals.length === 0 && !values.help ? 2 : 0;
  }
  const [first = '', second = ''] = positionals;
  const twoWord = `${first} ${second}`;
  const name = Object.hasOwn(COMMANDS, twoWord) ? twoWord : first;
  const command = COMMANDS[name];
  if (command === undefined) {
    io.err(`unknown command: ${first}\n\n${USAGE}`);
    return 2;
  }
  const args = positionals.slice(name.split(' ').length);
  try {
    return await runCommand(name, command, args, values, io);
  } catch (err) {
    if (err instanceof SaError) {
      io.err(values.json ? json({ error: err.code, message: err.message }) : `refused: ${err.message}`);
      return 1;
    }
    if (err instanceof UsageError) {
      io.err(`${err.message}\n\n${USAGE}`);
      return 2;
    }
    throw err;
  }
}

export class UsageError extends Error {}

async function runCommand(name: string, command: (c: Ctx) => number | Promise<number>, args: string[], values: Ctx['opts'], io: Io): Promise<number> {
  const booksPath = resolve(values.books);
  if (name === 'init') {
    const businessName = values.name;
    if (typeof businessName !== 'string') throw new UsageError('init needs --name "Business name"');
    const books = Books.create(booksPath, { name: businessName });
    books.close();
    io.out(values.json ? json({ created: booksPath }) : `Created ${booksPath}\nNext: sa actor add <your-handle> --kind human --name "Your Name"`);
    return 0;
  }
  if (name === 'example') {
    const folder = args[0];
    if (folder === undefined) throw new UsageError('example needs a folder name');
    const seed = values.seed;
    const s = buildExample(folder, typeof seed === 'string' ? { seed: seedNumber(seed) } : {});
    io.out(values.json ? json(s) : `Built Example Widget Co. (SYNTHETIC) in ${folder}
  ${s.sources} source documents, ${s.posted} posted entries, ${s.open} proposals waiting for a human
Next: cd ${folder} && sa proposals`);
    return 0;
  }
  const books = Books.open(booksPath);
  try {
    return await command({ books, args, opts: values, io, readFile: (p) => readFileSync(p, 'utf8') });
  } finally {
    books.close();
  }
}

function seedNumber(s: string): number {
  if (!/^[0-9]{1,9}$/.test(s)) throw new UsageError('--seed must be a whole number');
  return Number(s);
}
