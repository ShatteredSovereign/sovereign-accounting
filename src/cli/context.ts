/**
 * Shared CLI context, formatting helpers, argument readers, and package version utilities.
 * Placed at the base of the CLI layer to prevent circular imports between command modules.
 */
import { readFileSync } from 'node:fs';
import type { Books } from '../core/books.ts';
import { formatMoney } from '../core/money.ts';

const JSON_INDENT = 2;

/** Terminal I/O abstraction injected into CLI commands for deterministic testing. */
export interface Io {
  out(text: string): void;
  err(text: string): void;
  /** True only when both stdin and stdout are a terminal a person is typing into. */
  readonly interactive: boolean;
  prompt(question: string): Promise<string>;
  /** True only when a person asked for help in a terminal outside CI; adds Star/Feedback links to --help. */
  readonly starLinks?: boolean;
}

/** Per-invocation context passed to every CLI subcommand handler. */
export interface Ctx {
  readonly books: Books;
  readonly args: readonly string[];
  readonly opts: Readonly<Record<string, string | boolean | undefined>> & {
    readonly books: string;
    readonly json: boolean;
  };
  readonly io: Io;
  readonly readFile: (path: string) => string;
}

/** Raised when CLI flags or positional arguments are missing or invalid (exit code 2). */
export class UsageError extends Error {}

/** Renders a plain-text column-aligned table. */
export function table(
  header: readonly string[],
  rows: readonly (readonly string[])[],
  rightAlign: readonly number[] = [],
): string {
  const widths = header.map((h, i) => Math.max(h.length, ...rows.map((r) => (r[i] ?? '').length)));
  const line = (cells: readonly string[]): string =>
    cells
      .map((c, i) => (rightAlign.includes(i) ? c.padStart(widths[i] ?? 0) : c.padEnd(widths[i] ?? 0)))
      .join('  ')
      .trimEnd();
  return [line(header), line(widths.map((w) => '-'.repeat(w))), ...rows.map(line)].join('\n');
}

/** Formats integer cents with comma grouping for terminal tables. */
export function money(cents: bigint): string {
  return formatMoney(cents, { grouping: true });
}

/** Serializes data to JSON with bigint cents encoded as decimal strings. */
export function json(value: unknown): string {
  return JSON.stringify(
    value,
    (_k, v: unknown) => (typeof v === 'bigint' ? v.toString() : v),
    JSON_INDENT,
  );
}

/** Reads an optional string CLI option. */
export function opt(c: Ctx, key: string): string | undefined {
  const v = c.opts[key];
  return typeof v === 'string' ? v : undefined;
}

/** Reads a required string CLI option, throwing UsageError when absent. */
export function need(c: Ctx, key: string, hint: string): string {
  const v = opt(c, key);
  if (v === undefined) throw new UsageError(`missing --${key} ${hint}`);
  return v;
}

/** Reads a required positional argument, throwing UsageError when absent. */
export function arg(c: Ctx, i: number, what: string): string {
  const v = c.args[i];
  if (v === undefined) throw new UsageError(`missing ${what}`);
  return v;
}

/** Parses a positive integer argument, stripping optional proposal:/je:/JE- prefixes. */
export function intArg(c: Ctx, i: number, what: string): number {
  const raw = arg(c, i, what).replace(/^(proposal:|je:|JE-)/, '');
  if (!/^[1-9][0-9]{0,15}$/.test(raw)) throw new UsageError(`${what} must be a number`);
  return Number(raw);
}

/** Prints JSON when --json is set, otherwise prints the human-readable text. */
export function print(c: Ctx, data: unknown, text: () => string): number {
  c.io.out(c.opts.json ? json(data) : text());
  return 0;
}

/** True when the command line asks only for the version: --version or -v as the first argument. */
export function isVersionRequest(args: readonly string[]): boolean {
  return args[0] === '--version' || args[0] === '-v';
}

/** Reads the version field from this package's package.json. */
export function packageVersion(): string {
  const pkg = JSON.parse(
    readFileSync(new URL('../../package.json', import.meta.url), 'utf8'),
  ) as { version: string };
  return pkg.version;
}

/** Installs a clean EPIPE handler on stdout so piping output to head/etc. exits without a stack trace. */
export function installBrokenPipeHandler(
  stream: { on(event: 'error', listener: (err: NodeJS.ErrnoException) => void): unknown } = process.stdout,
  onEpipe: () => void = () => { process.exitCode = 0; },
): void {
  stream.on('error', (err: NodeJS.ErrnoException) => {
    if (err.code === 'EPIPE') {
      onEpipe();
      return;
    }
    throw err;
  });
}
