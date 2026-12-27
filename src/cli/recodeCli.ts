/**
 * `sa recode` — list suspense items and recode them onto a real GL account.
 */
import { listSuspenseItems, recodeByPattern, recodeItem, type RecodeResult, type SuspenseItem } from '../recode/index.ts';
import { json, need, opt, table, UsageError, type Ctx } from './context.ts';

function parseTargetId(raw: string): { kind: 'proposal' | 'entry'; id: number } {
  const je = /^(?:je:|JE-)?([1-9][0-9]{0,15})$/.exec(raw);
  const proposal = /^proposal:([1-9][0-9]{0,15})$/.exec(raw);
  if (proposal !== null) return { kind: 'proposal', id: Number(proposal[1]) };
  if (raw.startsWith('je:') || raw.startsWith('JE-')) {
    if (je === null) throw new UsageError('entry id must be je:N');
    return { kind: 'entry', id: Number(je[1]) };
  }
  if (je !== null) return { kind: 'proposal', id: Number(je[1]) };
  throw new UsageError('recode id must be a proposal number, proposal:N, or je:N');
}

function listText(items: readonly SuspenseItem[]): string {
  if (items.length === 0) return 'No suspense proposals or posted suspense entries.';
  return table(
    ['kind', 'id', 'date', 'memo', 'suspense'],
    items.map((i) => [i.kind, String(i.id), i.date, i.memo, i.suspenseAccounts.join(',')]),
  );
}

function resultText(results: readonly RecodeResult[]): string {
  return results.map((r) => {
    const posted = r.postedEntry === null ? 'proposed' : `posted je:${r.postedEntry}`;
    return `Recoded ${r.kind} ${r.sourceId} -> ${r.targetAccount} (${posted}, replacement proposal:${r.replacementProposalId}). Sign and post the replacement; recode never posts.`;
  }).join('\n');
}

function listOrUsage(c: Ctx): number {
  const items = listSuspenseItems(c.books);
  c.io.out(c.opts.json ? json(items) : listText(items));
  return 0;
}

function recodeMatching(c: Ctx, pattern: string): number {
  const by = need(c, 'as', '<handle>');
  const target = need(c, 'account', '<GL account number>');
  const results = recodeByPattern(c.books, pattern, target, by);
  c.io.out(c.opts.json ? json(results) : resultText(results) || 'No suspense items matched that pattern.');
  return 0;
}

/** `sa recode [list|ID] [--account N] [--pattern TEXT] --as HANDLE`. Recode never posts; a human signs on a TTY. */
export function recodeCommand(c: Ctx): number {
  const pattern = opt(c, 'pattern');
  if (pattern !== undefined) return recodeMatching(c, pattern);
  const first = c.args[0];
  if (first === 'pattern') return recodeMatching(c, c.args.slice(1).join(' '));
  if (first === undefined || first === 'list') return listOrUsage(c);
  const by = need(c, 'as', '<handle>');
  const target = need(c, 'account', '<GL account number>');
  const parsed = parseTargetId(first);
  const result = recodeItem(c.books, { ...parsed, targetAccount: target, by });
  c.io.out(c.opts.json ? json(result) : resultText([result]));
  return 0;
}
