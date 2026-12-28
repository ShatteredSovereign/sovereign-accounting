/** CLI commands for P1: intake, and listing or showing proposals with where each one came from. */
import type { Books, Proposal } from '../core/books.ts';
import { toCsv } from '../core/csv.ts';
import { formatMoney } from '../core/money.ts';
import type { Provenance } from '../core/events.ts';
import { formatEntryNo } from '../core/refs.ts';
import { DATE_ORDERS, type DateOrder } from '../intake/bank-csv/dates.ts';
import { parseCardSignOption, type CardSignOption } from '../intake/card-sign.ts';
import { intake, type IntakeItem, type IntakeOptions } from '../intake/intake.ts';
import { json, money, opt, table, UsageError, type Ctx } from './context.ts';
export { recodeCommand } from './recodeCli.ts';

const MAX_MEMO_WIDTH = 40;
const STATUS_PREFIX: Readonly<Record<IntakeItem['status'], string>> = {
  added: 'added      ',
  duplicate: 'duplicate  ',
  skipped: 'skipped    ',
};

function dateOrder(c: Ctx): DateOrder | undefined {
  const v = opt(c, 'date-format');
  if (v === undefined) return undefined;
  if (!(DATE_ORDERS as readonly string[]).includes(v)) throw new UsageError('--date-format must be mdy, dmy or ymd');
  return v as DateOrder;
}

function cardSignOption(c: Ctx): CardSignOption | undefined {
  const v = opt(c, 'card-sign');
  if (v === undefined) return undefined;
  try {
    return parseCardSignOption(v);
  } catch (err) {
    throw new UsageError(err instanceof Error ? err.message : '--card-sign must be auto, charge-negative, or charge-positive');
  }
}

function taxYearOption(c: Ctx): number | undefined {
  const taxYearRaw = opt(c, 'tax-year');
  if (taxYearRaw === undefined) return undefined;
  if (!/^[0-9]{4}$/.test(taxYearRaw)) throw new UsageError('--tax-year must be a four-digit year');
  return Number(taxYearRaw);
}

function optionalField<K extends string, V>(key: K, value: V | undefined): Partial<Record<K, V>> {
  return value === undefined ? {} : { [key]: value } as Partial<Record<K, V>>;
}

function buildIntakeOptions(c: Ctx, by: string): IntakeOptions {
  return {
    by,
    ...optionalField('bankAccount', opt(c, 'bank-account')),
    ...optionalField('offsetAccount', opt(c, 'offset-account')),
    ...optionalField('profile', opt(c, 'profile')),
    ...optionalField('provenance', opt(c, 'provenance') as Provenance | undefined),
    ...optionalField('dateOrder', dateOrder(c)),
    ...optionalField('taxYear', taxYearOption(c)),
    ...optionalField('cardSign', cardSignOption(c)),
  };
}

/** Handles `sa intake <file|folder> --as <handle>`. */
export const intakeCommand = (c: Ctx): number => {
  const target = c.args[0];
  if (target === undefined) throw new UsageError('missing file or folder');
  const by = opt(c, 'as');
  if (by === undefined) throw new UsageError('missing --as <handle>');
  const items = intake(c.books, target, buildIntakeOptions(c, by));
  c.io.out(c.opts.json ? json(items.map(jsonItem)) : intakeText(items));
  return 0;
};

/** The JSON form leaves out the parsed rows (they are the proposals) but keeps the checks. */
function jsonItem(i: IntakeItem): unknown {
  const { statement, ...rest } = i;
  return statement === null
    ? rest
    : { ...rest, statement: { profile: statement.profile, rows: statement.rows.length, errors: statement.errors, skipped: statement.skipped, checks: statement.checks } };
}

function formatIntakeHeader(i: IntakeItem): string {
  const srcPart = i.source === null ? '' : '  -> ' + i.source;
  const kindPart = i.kind === null ? '' : '  (' + i.kind + ')';
  const reasonPart = i.reason === null ? '' : ': ' + i.reason;
  return STATUS_PREFIX[i.status] + i.path + srcPart + kindPart + reasonPart;
}

function formatProposalRange(p: NonNullable<IntakeItem['proposals']>): string {
  const end = p.last === p.first ? '' : ' to proposal:' + String(p.last);
  return '           proposed proposal:' + String(p.first) + end + ' (not posted)';
}

function formatIntakeItem(i: IntakeItem): string[] {
  const lines = [formatIntakeHeader(i)];
  if (i.statement !== null) lines.push('           ' + statementText(i));
  if (i.proposals !== null) lines.push(formatProposalRange(i.proposals));
  for (const n of i.notes) lines.push('           note: ' + n);
  return lines;
}

function intakeText(items: readonly IntakeItem[]): string {
  const lines = items.flatMap(formatIntakeItem);
  const count = (s: IntakeItem['status']): number => items.filter((i) => i.status === s).length;
  lines.push('', String(count('added')) + ' added, ' + String(count('duplicate')) + ' duplicate, ' + String(count('skipped')) + ' skipped.');
  if (items.some((i) => i.proposals !== null)) {
    lines.push('Nothing is posted. Review with "sa proposals list", then a person signs and posts each one.');
  }
  return lines.join('\n');
}

function balanceSummary(bal: NonNullable<IntakeItem['statement']>['checks']['balance']): string {
  if (bal.status === 'tied') return 'running balance ties';
  if (bal.status === 'not_tied') return 'RUNNING BALANCE DOES NOT TIE at line(s) ' + (bal.breaks ?? []).join(', ');
  return 'no running balance to tie';
}

function statementFlags(s: NonNullable<IntakeItem['statement']>): string[] {
  const c = s.checks;
  const flags: string[] = [];
  if (c.possibleDuplicates.length > 0) {
    flags.push(String(c.possibleDuplicates.length) + ' possible duplicate group(s): lines ' + c.possibleDuplicates.map((g) => g.join('+')).join(', '));
  }
  if (c.formulaLike.length > 0) {
    flags.push('formula-looking text at line(s) ' + c.formulaLike.join(', ') + ' (kept as plain text)');
  }
  if (s.skippedCount > 0) flags.push(String(s.skippedCount) + ' line(s) skipped');
  return flags;
}

function statementText(i: IntakeItem): string {
  const s = i.statement;
  if (s === null) return '';
  const c = s.checks;
  const flags = statementFlags(s);
  const suffix = flags.length > 0 ? '; ' + flags.join('; ') : '';
  return `${s.label}: ${String(c.rows)} rows ${c.from ?? ''} to ${c.to ?? ''}, in ${money(BigInt(c.inCents))}, out ${money(BigInt(c.outCents))}; ${balanceSummary(c.balance)}${suffix}`;
}

function total(p: Proposal): bigint {
  return p.entry.lines.reduce((t, l) => (BigInt(l.amountCents) > 0n ? t + BigInt(l.amountCents) : t), 0n);
}

function citeShort(p: Proposal): string {
  return p.entry.cites.map((x) => x.source + (x.line === null ? '' : ' line ' + String(x.line))).join('; ');
}

function proposalsCsv(list: readonly Proposal[]): string {
  const rows = list.map((p) => [
    String(p.id), p.entry.date, p.entry.memo, formatMoney(total(p)), p.proposedBy,
    p.postedAs === null ? '' : formatEntryNo(p.postedAs), citeShort(p), p.contentHash,
  ]);
  return toCsv([['proposal', 'date', 'memo', 'amount', 'proposed_by', 'posted_as', 'cites', 'content_hash'], ...rows]).trimEnd();
}

function proposalsTable(list: readonly Proposal[], which: 'all' | 'posted' | 'open'): string {
  if (list.length === 0) return 'No ' + (which === 'all' ? '' : which + ' ') + 'proposals.';
  const rows = list.map((p) => [
    'proposal:' + String(p.id), p.entry.date, clip(p.entry.memo, MAX_MEMO_WIDTH), money(total(p)),
    p.proposedBy, p.postedAs === null ? '' : 'je:' + String(p.postedAs), citeShort(p),
  ]);
  return table(['proposal', 'date', 'memo', 'amount', 'by', 'posted', 'cites'], rows, [3]);
}

/** Handles `sa proposals list [--all | --posted] [--csv]`. */
export const proposalsList = (c: Ctx): number => {
  const which = c.opts.all === true ? 'all' : c.opts.posted === true ? 'posted' : 'open';
  const list = c.books.proposals(which);
  if (c.opts.csv === true) {
    c.io.out(proposalsCsv(list));
    return 0;
  }
  c.io.out(c.opts.json ? json(list) : proposalsTable(list, which));
  return 0;
};

function clip(s: string, n: number): string {
  return s.length <= n ? s : s.slice(0, n - 1) + '…';
}

/** Each citation with the cited file's sha-256, so "which bytes, which line" is on screen. */
export function citeDetail(books: Books, p: Proposal): string[] {
  return p.entry.cites.map((x) => {
    const s = books.source(x.source);
    return '  ' + x.source + ' ' + s.originalName + (x.line === null ? '' : ', line ' + String(x.line)) + (x.page === null ? '' : ', page ' + String(x.page)) + '\n    sha256 ' + s.sha256;
  });
}
