/** The CLI subcommands. Each one reads its arguments, calls the Books API and prints the result. */
import type { Books, Proposal } from '../core/books.ts';
import type { AccountClass, ActorKind, NormalSide, Provenance, SignRole } from '../core/events.ts';
import { fail } from '../core/errors.ts';
import { formatEntryNo, parseRef } from '../core/refs.ts';
import { parseEntryJson } from './entry-json.ts';
import { json, money, table } from './format.ts';
import { UsageError, type Io } from './main.ts';

export interface Ctx {
  readonly books: Books;
  readonly args: readonly string[];
  readonly opts: Readonly<Record<string, string | boolean | undefined>> & { readonly books: string; readonly json: boolean };
  readonly io: Io;
  readonly readFile: (path: string) => string;
}

function need(c: Ctx, key: string, hint: string): string {
  const v = c.opts[key];
  if (typeof v !== 'string') throw new UsageError(`missing --${key} ${hint}`);
  return v;
}

function arg(c: Ctx, i: number, what: string): string {
  const v = c.args[i];
  if (v === undefined) throw new UsageError(`missing ${what}`);
  return v;
}

function opt(c: Ctx, key: string): string | undefined {
  const v = c.opts[key];
  return typeof v === 'string' ? v : undefined;
}

function print(c: Ctx, data: unknown, text: () => string): number {
  c.io.out(c.opts.json ? json(data) : text());
  return 0;
}

function intArg(c: Ctx, i: number, what: string): number {
  const raw = arg(c, i, what).replace(/^(proposal:|je:|JE-)/, '');
  if (!/^[1-9][0-9]{0,15}$/.test(raw)) throw new UsageError(`${what} must be a number`);
  return Number(raw);
}

function proposalText(p: Proposal): string {
  const e = p.entry;
  const rows = e.lines.map((l) => {
    const cents = BigInt(l.amountCents);
    return [String(l.n), l.account, cents > 0n ? money(cents) : '', cents < 0n ? money(-cents) : '', l.memo ?? ''];
  });
  const cites = e.cites.map((x) => `  ${x.source}${x.page === null ? '' : ` page ${x.page}`}${x.line === null ? '' : ` line ${x.line}`}${x.quote === null ? '' : ` "${x.quote}"${x.quoteChecked ? ' (quote checked)' : ' (quote not checked)'}`}`);
  return [
    `proposal:${p.id}  ${e.date}  ${e.kind}  proposed by ${p.proposedBy}${p.postedAs === null ? '  (not posted)' : `  (posted as ${formatEntryNo(p.postedAs)})`}`,
    `memo: ${e.memo}${e.reversesEntry === null ? '' : `  (reverses je:${e.reversesEntry})`}`,
    table(['#', 'account', 'debit', 'credit', 'memo'], rows, [2, 3]),
    'cites:',
    ...cites,
    `content hash: ${p.contentHash}`,
  ].join('\n');
}

const actorAdd = (c: Ctx): number => {
  const pub = opt(c, 'public-key');
  const a = c.books.addActor({
    handle: arg(c, 0, 'handle'), kind: need(c, 'kind', 'human|agent|code') as ActorKind, displayName: need(c, 'name', '"Display name"'),
    ...(pub === undefined ? {} : { publicKey: c.readFile(pub) }),
  }, opt(c, 'as') ?? 'system');
  return print(c, a, () => `Added ${a.kind} ${a.handle} (${a.displayName})${a.hasKey ? ' with a signing key' : ''}`);
};

const accountAdd = (c: Ctx): number => {
  const normal = opt(c, 'normal');
  const a = c.books.addAccount({
    number: arg(c, 0, 'account number'), name: c.args.slice(1).join(' ') || arg(c, 1, 'account name'),
    class: need(c, 'class', 'A|L|E|R|X') as AccountClass, ...(normal === undefined ? {} : { normal: normal as NormalSide }),
  }, need(c, 'as', '<handle>'));
  return print(c, a, () => `Added account ${a.number} ${a.name} (class ${a.class}, normal ${a.normal === 'D' ? 'debit' : 'credit'})`);
};

const sourceAdd = (c: Ctx): number => {
  const prov = opt(c, 'provenance');
  const s = c.books.addSource({ path: arg(c, 0, 'file'), ...(prov === undefined ? {} : { provenance: prov as Provenance }) }, need(c, 'as', '<handle>'));
  return print(c, s, () => `Recorded ${s.displayNo}: ${s.originalName} (${s.mediaType}, ${s.bytes} bytes)\nsha256 ${s.sha256}\nstored read-only at ${s.storedPath}`);
};

const propose = (c: Ctx): number => {
  const p = c.books.propose(parseEntryJson(c.readFile(arg(c, 0, 'entry JSON file'))), need(c, 'as', '<handle>'));
  return print(c, p, () => `${proposalText(p)}\n\nNothing is posted yet. A human must review, then run:\n  sa sign proposal:${p.id} --as <human> --role approver --statement "..."\n  sa post ${p.id} --as <human>`);
};

const show = (c: Ctx): number => {
  const ref = arg(c, 0, 'reference such as proposal:3');
  const r = parseRef(ref);
  switch (r.kind) {
    case 'proposal': {
      const p = c.books.proposal(r.id);
      return print(c, { ...p, signoffs: c.books.signoffs(ref) }, () => `${proposalText(p)}\n${signoffText(c, ref)}`);
    }
    case 'je': {
      const p = c.books.proposals('posted').find((x) => x.postedAs === r.number);
      if (!p) fail('NOT_FOUND', `no ${ref}`);
      return print(c, p, () => `${formatEntryNo(r.number)}\n${proposalText(p)}`);
    }
    case 'src': {
      const s = c.books.source(r.displayNo);
      return print(c, s, () => Object.entries(s).map(([k, v]) => `${k}: ${String(v)}`).join('\n'));
    }
    case 'acct':
      return gl({ ...c, opts: { ...c.opts, account: r.number } });
    case 'tb':
      return print(c, c.books.subject(ref), () => `${tbText(c, r.asOf)}\ncontent hash: ${c.books.subject(ref).contentHash}\n${signoffText(c, ref)}`);
    case 'sig':
      return fail('NOT_ALLOWED', 'show a sign-off through its subject, e.g. sa show proposal:3');
  }
};

function signoffText(c: Ctx, ref: string): string {
  const s = c.books.signoffs(ref);
  if (s.length === 0) return 'sign-offs: none';
  return ['sign-offs:', ...s.map((x) => `  sig:${x.id} ${x.role} by ${x.signer} at ${x.signedAt}${x.current ? '' : '  NO LONGER MATCHES'}${x.signed ? '  (key-signed)' : ''}: "${x.statement}"`)].join('\n');
}

const sign = async (c: Ctx): Promise<number> => {
  const subject = arg(c, 0, 'subject such as proposal:3');
  const by = need(c, 'as', '<your handle>');
  const role = need(c, 'role', 'approver|reviewer|preparer') as SignRole;
  const statement = need(c, 'statement', '"what you checked"');
  const actor = c.books.actor(by);
  if (actor.kind !== 'human') fail('NOT_ALLOWED', `${by} is registered as ${actor.kind}, not human; only humans sign`);
  if (!c.io.interactive) fail('NOT_ALLOWED', 'signing must be typed by a person in a terminal; it cannot be run from a script or by an agent');
  const s = c.books.subject(subject);
  const r = parseRef(subject);
  c.io.out(r.kind === 'proposal' ? proposalText(c.books.proposal(r.id)) : r.kind === 'tb' ? tbText(c, r.asOf) : '');
  c.io.out(`\nYou are signing ${subject} as ${role}: "${statement}"\ncontent hash ${s.contentHash}`);
  const typed = (await c.io.prompt(`Type the first 8 characters of the content hash (${s.contentHash.slice(0, 8)}) to sign as ${by}, or press Enter to cancel: `)).trim();
  if (typed !== s.contentHash.slice(0, 8)) {
    c.io.err('Not signed.');
    return 1;
  }
  const key = opt(c, 'key');
  const sig = c.books.sign({ subject, role, statement, contentHash: s.contentHash, ...(key === undefined ? {} : { privateKey: c.readFile(key) }) }, by);
  return print(c, sig, () => `Signed: sig:${sig.id} ${sig.role} on ${sig.subject} by ${sig.signer}${sig.signed ? ' (key-signed)' : ''}`);
};

const post = (c: Ctx): number => {
  const e = c.books.post(intArg(c, 0, 'proposal number'), need(c, 'as', '<your handle>'));
  return print(c, e, () => `Posted ${formatEntryNo(e.number)} (je:${e.number}) from proposal:${e.proposalId}: ${e.date} ${e.memo}, ${money(e.totalCents)}`);
};

const reverse = (c: Ctx): number => {
  const memo = opt(c, 'memo');
  const draft = c.books.draftReversal(intArg(c, 0, 'entry number'), { date: need(c, 'date', 'YYYY-MM-DD'), ...(memo === undefined ? {} : { memo }) });
  const p = c.books.propose(draft, need(c, 'as', '<handle>'));
  return print(c, p, () => `${proposalText(p)}\n\nThe reversal is a proposal. Sign and post it like any other entry.`);
};

function tbText(c: Ctx, asOf: string | undefined): string {
  const tb = c.books.trialBalance(asOf === undefined ? {} : { asOf });
  const rows = tb.rows.map((r) => [r.account, r.name, r.debitCents === 0n ? '' : money(r.debitCents), r.creditCents === 0n ? '' : money(r.creditCents)]);
  rows.push(['', 'Total', money(tb.totalDebitCents), money(tb.totalCreditCents)]);
  return `${c.books.name}\nTrial balance${tb.asOf === null ? '' : ` as of ${tb.asOf}`}\n${table(['account', 'name', 'debit', 'credit'], rows, [2, 3])}\n${tb.balanced ? 'Debits equal credits.' : 'OUT OF BALANCE'}`;
}

const tb = (c: Ctx): number => {
  const asOf = opt(c, 'as-of');
  return print(c, c.books.trialBalance(asOf === undefined ? {} : { asOf }), () => tbText(c, asOf));
};

const gl = (c: Ctx): number => {
  const q = { account: opt(c, 'account'), from: opt(c, 'from'), to: opt(c, 'to') };
  const ledger = c.books.generalLedger(Object.fromEntries(Object.entries(q).filter(([, v]) => v !== undefined)));
  return print(c, ledger, () => ledger.map((a) => {
    const rows = a.lines.map((l) => [l.date, `je:${l.entry}`, l.memo, money(l.amountCents), money(a.normal === 'D' ? l.balanceCents : -l.balanceCents)]);
    const show = (x: bigint): string => money(a.normal === 'D' ? x : -x);
    return `${a.account} ${a.name}  (opening ${show(a.openingCents)}, closing ${show(a.closingCents)}, shown ${a.normal === 'D' ? 'debit' : 'credit'}-positive)\n${table(['date', 'entry', 'memo', 'amount (debit +)', 'balance'], rows, [3, 4])}`;
  }).join('\n\n'));
};

const verify = (c: Ctx): number => {
  const head = opt(c, 'head');
  const r = c.books.verify(head === undefined ? {} : { expectedHead: head });
  print(c, r, () => [
    r.ok ? `OK: ${r.journalRows} journal rows check out.` : `FAILED: ${r.problems.length} problem(s).`,
    ...r.problems.map((p) => `  ${p.code}: ${p.message}`),
    ...r.warnings.map((p) => `  warning ${p.code}: ${p.message}`),
    `head ${r.head}`,
    'Keep a copy of the head somewhere else; "sa verify --head <that hash>" later proves history up to it was not rewritten.',
  ].join('\n'));
  return r.ok ? 0 : 1;
};

const status = (c: Ctx): number => {
  const s = c.books.status();
  return print(c, s, () => `${s.name}
  ${s.actors} actors, ${s.accounts} accounts, ${s.sources} source documents
  ${s.entries} posted entries, ${s.openProposals} proposals waiting for review
  journal rows: ${s.head.seq}, head ${s.head.hash}`);
};

export const COMMANDS: Record<string, (c: Ctx) => number | Promise<number>> = {
  init: () => 0,
  example: () => 0,
  status,
  'actor add': actorAdd,
  actors: (c) => print(c, c.books.actors(), () => table(['handle', 'kind', 'name', 'key'], c.books.actors().map((a) => [a.handle, a.kind, a.displayName, a.hasKey ? 'yes' : '']))),
  'account add': accountAdd,
  accounts: (c) => print(c, c.books.accounts(), () => table(['number', 'name', 'class', 'normal'], c.books.accounts().map((a) => [a.number, a.name, a.class, a.normal]))),
  'source add': sourceAdd,
  sources: (c) => print(c, c.books.sources(), () => table(['id', 'name', 'type', 'bytes', 'sha256'], c.books.sources().map((s) => [s.displayNo, s.originalName, s.mediaType, String(s.bytes), s.sha256.slice(0, 16)]), [3])),
  propose,
  proposals: (c) => {
    const which = c.opts.all === true ? 'all' : c.opts.posted === true ? 'posted' : 'open';
    const list = c.books.proposals(which);
    return print(c, list, () => list.length === 0 ? `No ${which === 'all' ? '' : `${which} `}proposals.` : table(['proposal', 'date', 'memo', 'amount', 'by', 'posted'],
      list.map((p) => [`proposal:${p.id}`, p.entry.date, p.entry.memo, money(p.entry.lines.reduce((t, l) => (BigInt(l.amountCents) > 0n ? t + BigInt(l.amountCents) : t), 0n)), p.proposedBy, p.postedAs === null ? '' : `je:${p.postedAs}`]), [3]));
  },
  show,
  sign,
  post,
  reverse,
  tb,
  gl,
  verify,
};
