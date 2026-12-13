/** CLI commands for P1: intake, and listing or showing proposals with where each one came from. */
import type { Books, Proposal } from '../core/books.ts';
import { toCsv } from '../core/csv.ts';
import { formatMoney } from '../core/money.ts';
import type { Provenance } from '../core/events.ts';
import { formatEntryNo } from '../core/refs.ts';
import { DATE_ORDERS, type DateOrder } from '../intake/bank-csv/dates.ts';
import { intake, type IntakeItem } from '../intake/intake.ts';
import { json, money, table } from './format.ts';
import { UsageError } from './main.ts';
import type { Ctx } from './commands.ts';

function opt(c: Ctx, key: string): string | undefined {
  const v = c.opts[key];
  return typeof v === 'string' ? v : undefined;
}

function dateOrder(c: Ctx): DateOrder | undefined {
  const v = opt(c, 'date-format');
  if (v === undefined) return undefined;
  if (!(DATE_ORDERS as readonly string[]).includes(v)) throw new UsageError('--date-format must be mdy, dmy or ymd');
  return v as DateOrder;
}

export const intakeCommand = (c: Ctx): number => {
  const target = c.args[0];
  if (target === undefined) throw new UsageError('missing file or folder');
  const by = opt(c, 'as');
  if (by === undefined) throw new UsageError('missing --as <handle>');
  const [bank, offset, profile, prov, order] = [opt(c, 'bank-account'), opt(c, 'offset-account'), opt(c, 'profile'), opt(c, 'provenance'), dateOrder(c)];
  const items = intake(c.books, target, {
    by,
    ...(bank === undefined ? {} : { bankAccount: bank }),
    ...(offset === undefined ? {} : { offsetAccount: offset }),
    ...(profile === undefined ? {} : { profile }),
    ...(prov === undefined ? {} : { provenance: prov as Provenance }),
    ...(order === undefined ? {} : { dateOrder: order }),
  });
  c.io.out(c.opts.json ? json(items.map(jsonItem)) : intakeText(items));
  return 0;
};

/** The JSON form leaves out the parsed rows (they are the proposals) but keeps the checks. */
function jsonItem(i: IntakeItem): unknown {
  const { statement, ...rest } = i;
  return statement === null ? rest : { ...rest, statement: { profile: statement.profile, rows: statement.rows.length, errors: statement.errors, skipped: statement.skipped, checks: statement.checks } };
}

function intakeText(items: readonly IntakeItem[]): string {
  const lines: string[] = [];
  for (const i of items) {
    const head = i.status === 'skipped' ? 'skipped    ' : i.status === 'duplicate' ? 'duplicate  ' : 'added      ';
    lines.push(head + i.path + (i.source === null ? '' : '  -> ' + i.source) + (i.kind === null ? '' : '  (' + i.kind + ')') + (i.reason === null ? '' : ': ' + i.reason));
    if (i.statement !== null) lines.push('           ' + statementText(i));
    if (i.proposals !== null) lines.push('           proposed proposal:' + String(i.proposals.first) + (i.proposals.last === i.proposals.first ? '' : ' to proposal:' + String(i.proposals.last)) + ' (not posted)');
    for (const n of i.notes) lines.push('           note: ' + n);
  }
  const count = (s: IntakeItem['status']): number => items.filter((i) => i.status === s).length;
  lines.push('', String(count('added')) + ' added, ' + String(count('duplicate')) + ' duplicate, ' + String(count('skipped')) + ' skipped.');
  if (items.some((i) => i.proposals !== null)) lines.push('Nothing is posted. Review with "sa proposals list", then a person signs and posts each one.');
  return lines.join('\n');
}

function statementText(i: IntakeItem): string {
  const s = i.statement;
  if (s === null) return '';
  const c = s.checks;
  const bal = c.balance.status === 'tied' ? 'running balance ties' : c.balance.status === 'not_tied' ? 'RUNNING BALANCE DOES NOT TIE at line(s) ' + (c.balance.breaks ?? []).join(', ') : 'no running balance to tie';
  const flags = [
    ...(c.possibleDuplicates.length > 0 ? [String(c.possibleDuplicates.length) + ' possible duplicate group(s): lines ' + c.possibleDuplicates.map((g) => g.join('+')).join(', ')] : []),
    ...(c.formulaLike.length > 0 ? ['formula-looking text at line(s) ' + c.formulaLike.join(', ') + ' (kept as plain text)'] : []),
    ...(s.skippedCount > 0 ? [String(s.skippedCount) + ' line(s) skipped'] : []),
  ];
  return s.label + ': ' + String(c.rows) + ' rows ' + (c.from ?? '') + ' to ' + (c.to ?? '') + ', in ' + money(BigInt(c.inCents)) + ', out ' + money(BigInt(c.outCents)) + '; ' + bal + (flags.length > 0 ? '; ' + flags.join('; ') : '');
}

function total(p: Proposal): bigint {
  return p.entry.lines.reduce((t, l) => (BigInt(l.amountCents) > 0n ? t + BigInt(l.amountCents) : t), 0n);
}

function citeShort(p: Proposal): string {
  return p.entry.cites.map((x) => x.source + (x.line === null ? '' : ' line ' + String(x.line))).join('; ');
}

export const proposalsList = (c: Ctx): number => {
  const which = c.opts.all === true ? 'all' : c.opts.posted === true ? 'posted' : 'open';
  const list = c.books.proposals(which);
  if (c.opts.csv === true) {
    // An export path: every cell goes through the formula-injection guard in toCsv.
    const rows = list.map((p) => [String(p.id), p.entry.date, p.entry.memo, formatMoney(total(p)), p.proposedBy, p.postedAs === null ? '' : formatEntryNo(p.postedAs), citeShort(p), p.contentHash]);
    c.io.out(toCsv([['proposal', 'date', 'memo', 'amount', 'proposed_by', 'posted_as', 'cites', 'content_hash'], ...rows]).trimEnd());
    return 0;
  }
  if (c.opts.json) {
    c.io.out(json(list));
    return 0;
  }
  c.io.out(list.length === 0 ? 'No ' + (which === 'all' ? '' : which + ' ') + 'proposals.' : table(['proposal', 'date', 'memo', 'amount', 'by', 'posted', 'cites'],
    list.map((p) => ['proposal:' + String(p.id), p.entry.date, clip(p.entry.memo, 40), money(total(p)), p.proposedBy, p.postedAs === null ? '' : 'je:' + String(p.postedAs), citeShort(p)]), [3]));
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
