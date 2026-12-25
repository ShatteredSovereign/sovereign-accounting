/**
 * CLI subcommands for Proforma-driven Annual Client Organizer (`sa organizer generate|status`)
 * and entity-specific Engagement/Credits/Elections Checklists (`sa checklists list|evaluate|signoff`).
 */
import { resolve } from 'node:path';
import {
  evaluateEntityChecklist,
  generateClientOrganizer,
  getChecklistTemplate,
  listChecklistEntityTypes,
  recordChecklistSignoff,
  renderOrganizerHtml,
  renderOrganizerMarkdown,
  summarizeOrganizerStatus,
  type ChecklistBinder,
  type ChecklistEntityType,
  type ChecklistSignoffAnswer,
  type ClientOrganizerPacket,
  type ProformaPackage,
} from '../firm/index.ts';
import { readBytesNoSymlink, writeTextAtomic } from './atomicWriteCli.ts';
import { json, opt, print, table, UsageError, type Ctx, type Io } from './context.ts';

const DECODER = new TextDecoder('utf-8', { fatal: true });

function readJsonNoSymlink(filePath: string): unknown {
  const bytes = readBytesNoSymlink(resolve(filePath));
  return JSON.parse(DECODER.decode(bytes)) as unknown;
}

function parseOptionalYear(raw: string | undefined): number | undefined {
  if (raw === undefined) return undefined;
  if (!/^[0-9]{4}$/.test(raw)) throw new UsageError('--tax-year must be a four-digit year');
  return Number(raw);
}

function renderOrganizerByFormat(packet: ClientOrganizerPacket, format: string): string {
  if (format === 'html') return renderOrganizerHtml(packet);
  if (format === 'md') return renderOrganizerMarkdown(packet);
  return JSON.stringify(packet, null, 2);
}

/** `sa organizer generate <proforma.json> --out <file> [--format json|html|md] [--tax-year YYYY]`. */
export function organizerGenerateNoBooks(args: readonly string[], opts: Ctx['opts'], io: Io): number {
  const proformaPath = args[0];
  if (proformaPath === undefined) throw new UsageError('missing <proforma.json>');
  const outPath = resolve(needStringOpt(opts, 'out'));
  const format = typeof opts['format'] === 'string' ? opts['format'] : 'json';
  const taxYear = parseOptionalYear(typeof opts['tax-year'] === 'string' ? opts['tax-year'] : undefined);
  const packet = generateClientOrganizer(readJsonNoSymlink(proformaPath) as ProformaPackage, taxYear === undefined ? {} : { taxYear });
  writeTextAtomic(outPath, renderOrganizerByFormat(packet, format));
  const summary = { written: outPath, format, documents: packet.documents.length, questions: packet.questions.length };
  io.out(opts.json ? json(summary) : `Wrote ${format} organizer (${String(packet.documents.length)} docs) to ${outPath}`);
  return 0;
}

/** `sa organizer status <organizer.json>`. */
export function organizerStatusNoBooks(args: readonly string[], opts: Ctx['opts'], io: Io): number {
  const filePath = args[0];
  if (filePath === undefined) throw new UsageError('missing <organizer.json>');
  const packet = readJsonNoSymlink(filePath) as ClientOrganizerPacket;
  const s = summarizeOrganizerStatus(packet);
  const text = `${s.clientName} (${String(s.taxYear)}): ${String(s.receivedDocs)}/${String(s.totalDocs)} docs received (${String(s.missingDocs)} missing), ${String(s.answeredQuestions)}/${String(s.totalQuestions)} questions answered, ready=${String(s.readyForPrep)}`;
  io.out(opts.json ? json(s) : text);
  return 0;
}

/** `sa checklists list [--entity <type>]`. */
export function checklistsListNoBooks(_args: readonly string[], opts: Ctx['opts'], io: Io): number {
  const entity = typeof opts['entity'] === 'string' ? opts['entity'] : undefined;
  if (entity === undefined) {
    const types = listChecklistEntityTypes();
    io.out(opts.json ? json(types) : types.join('\n'));
    return 0;
  }
  const items = getChecklistTemplate(entity);
  const text = table(
    ['id', 'category', 'citation', 'title'],
    items.map((i) => [i.id, i.category, i.citation, i.title]),
  );
  io.out(opts.json ? json(items) : text);
  return 0;
}

/** `sa checklists evaluate --entity <type> [--tax-year YYYY] [--as-of DATE] [--out <file>]`. */
export function checklistsEvaluateCommand(c: Ctx): number {
  const entity = opt(c, 'entity');
  if (entity === undefined) throw new UsageError('missing --entity <type>');
  const taxYear = parseOptionalYear(opt(c, 'tax-year'));
  const asOf = opt(c, 'as-of');
  const binder = evaluateEntityChecklist(c.books, entity as ChecklistEntityType, {
    ...(taxYear === undefined ? {} : { taxYear }),
    ...(asOf === undefined ? {} : { asOf }),
  });
  const outPath = opt(c, 'out');
  if (outPath !== undefined) writeTextAtomic(resolve(outPath), JSON.stringify(binder, null, 2));
  return print(c, binder, () =>
    table(
      ['id', 'triggered', 'title', 'reason'],
      binder.items.map((i) => [i.id, i.triggered ? 'YES' : 'no', i.title, i.triggerReason]),
    ),
  );
}

function needStringOpt(opts: Ctx['opts'], key: string): string {
  const val = opts[key];
  if (typeof val !== 'string' || val === '') throw new UsageError(`missing --${key}`);
  return val;
}

/** `sa checklists signoff <binder.json> --item <id> --answer <yes|no|na|needs-client-info> --as <handle> [--role preparer|reviewer]`. */
export function checklistsSignoffNoBooks(args: readonly string[], opts: Ctx['opts'], io: Io): number {
  const filePath = args[0];
  if (filePath === undefined) throw new UsageError('missing <binder.json>');
  const itemId = needStringOpt(opts, 'item');
  const answer = needStringOpt(opts, 'answer') as ChecklistSignoffAnswer;
  const actor = needStringOpt(opts, 'as');
  const role = opts['role'] === 'reviewer' ? 'reviewer' : 'preparer';
  const notes = typeof opts['memo'] === 'string' ? opts['memo'] : undefined;
  const updated = recordChecklistSignoff(readJsonNoSymlink(filePath) as ChecklistBinder, {
    itemId,
    answer,
    actor,
    role,
    ...(notes === undefined ? {} : { notes }),
  });
  const outTarget = typeof opts['out'] === 'string' ? resolve(opts['out']) : resolve(filePath);
  writeTextAtomic(outTarget, JSON.stringify(updated, null, 2));
  io.out(opts.json ? json(updated) : `Signed off ${itemId} as ${answer} (${role}: ${actor}) -> ${outTarget}`);
  return 0;
}
