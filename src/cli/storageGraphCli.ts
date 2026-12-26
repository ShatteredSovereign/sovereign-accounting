/**
 * CLI subcommands for Atomic Backup Snapshots, Workpaper Revisioning & Owner Trash,
 * and Flexible Firm Client Numbering & Relationship Graph.
 */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { createAtomicSnapshot, listSnapshots, restoreSnapshot, verifySnapshot } from '../backup/index.ts';
import {
  addRelationshipLink,
  getConsolidatedGroupForTaxYear,
  getHouseholdForTaxYear,
  listClients,
  registerClient,
  type ClientEntityKind,
  type ExternalAliasSystem,
  type RelationshipKind,
} from '../client-graph/index.ts';
import {
  getWorkpaperHistory,
  restoreWorkpaperFile,
  softDeleteWorkpaperFile,
  writeWorkpaperFile,
  type WorkpaperRestoreMode,
  type WorkpaperRole,
} from '../workpapers/index.ts';
import { arg, need, opt, print, table, UsageError, type Ctx } from './context.ts';

function resolveDataDir(c: Ctx): string {
  const explicit = opt(c, 'data-dir');
  return explicit ? resolve(explicit) : dirname(resolve(c.opts.books));
}

function parseIntOpt(raw: string | undefined, flag: string, fallback?: number): number {
  if (raw === undefined) {
    if (fallback !== undefined) return fallback;
    throw new UsageError(`missing --${flag}`);
  }
  const n = Number(raw);
  if (!Number.isInteger(n)) throw new UsageError(`--${flag} must be an integer`);
  return n;
}

/** `sa snapshot create` — creates a verified self-contained atomic SQLite snapshot. */
export function snapshotCreateCommand(c: Ctx): number {
  const dataDir = resolveDataDir(c);
  const retentionRaw = opt(c, 'retention');
  const retentionLimit = retentionRaw !== undefined ? parseIntOpt(retentionRaw, 'retention') : undefined;
  const rec = createAtomicSnapshot({
    dataDir,
    booksPath: resolve(c.opts.books),
    ...(retentionLimit !== undefined ? { retentionLimit } : {}),
  });
  return print(c, rec, () => `Snapshot ${rec.id} created (${rec.bytes} bytes, sha256=${rec.sha256})`);
}

/** `sa snapshot list` — lists atomic snapshots recorded in manifest.json. */
export function snapshotListCommand(c: Ctx): number {
  const rows = listSnapshots(resolveDataDir(c));
  return print(c, rows, () =>
    table(
      ['id', 'createdAt', 'trigger', 'headSeq', 'bytes'],
      rows.map((r) => [r.id, r.createdAt, r.trigger, String(r.booksHeadSeq), String(r.bytes)]),
      [3, 4],
    ),
  );
}

/** `sa snapshot verify <id>` — verifies snapshot SHA-256 and ledger hash chain. */
export function snapshotVerifyCommand(c: Ctx): number {
  const id = arg(c, 0, 'snapshot id');
  const res = verifySnapshot(resolveDataDir(c), id);
  const code = res.ok ? 0 : 1;
  print(c, res, () => (res.ok ? `Snapshot ${id} verified OK (headSeq=${String(res.booksHeadSeq)})` : `Snapshot ${id} FAILED: ${res.problems.join('; ')}`));
  return code;
}

/** `sa snapshot restore <id> --out <dir>` — drop-in hardware recovery into a clean folder. */
export function snapshotRestoreCommand(c: Ctx): number {
  const id = arg(c, 0, 'snapshot id');
  const targetDir = resolve(need(c, 'out', '<target-dir>'));
  const res = restoreSnapshot({ dataDir: resolveDataDir(c), snapshotId: id, targetDir, overwrite: Boolean(c.opts.overwrite) });
  return print(c, res, () => `Restored snapshot ${id} to ${res.restoredBooksPath} (verified)`);
}

/** `sa workpaper put <client-uuid> <rel-path> --file <src> --as <actor>` */
export function workpaperPutCommand(c: Ctx): number {
  const clientUuid = arg(c, 0, 'client uuid');
  const relativePath = arg(c, 1, 'relative workpaper path');
  const srcPath = resolve(need(c, 'file', '<source-file>'));
  const actor = need(c, 'as', '<actor>');
  const rec = writeWorkpaperFile({
    dataDir: resolveDataDir(c),
    clientUuid,
    relativePath,
    content: readFileSync(srcPath),
    actor,
    ...(opt(c, 'note') !== undefined ? { note: String(opt(c, 'note')) } : {}),
  });
  return print(c, rec, () => `Saved ${rec.relativePath} v${rec.currentVersion} (${rec.bytes} bytes, sha256=${rec.currentSha256})`);
}

/** `sa workpaper history <client-uuid> <rel-path>` */
export function workpaperHistoryCommand(c: Ctx): number {
  const clientUuid = arg(c, 0, 'client uuid');
  const relativePath = arg(c, 1, 'relative workpaper path');
  const rec = getWorkpaperHistory(resolveDataDir(c), clientUuid, relativePath);
  return print(c, rec, () =>
    table(
      ['ver', 'timestamp', 'actor', 'bytes', 'sha256'],
      rec.revisions.map((r) => [`v${r.version}`, r.timestamp, r.actor, String(r.bytes), r.sha256.slice(0, 12)]),
      [3],
    ),
  );
}

/** `sa workpaper delete <client-uuid> <rel-path> --as <actor>` */
export function workpaperDeleteCommand(c: Ctx): number {
  const clientUuid = arg(c, 0, 'client uuid');
  const relativePath = arg(c, 1, 'relative workpaper path');
  const actor = need(c, 'as', '<actor>');
  const rec = softDeleteWorkpaperFile({ dataDir: resolveDataDir(c), clientUuid, relativePath, actor });
  return print(c, rec, () => `Moved ${rec.relativePath} to owner-only Trash (${String(rec.trashFileName)})`);
}

/** `sa workpaper restore <client-uuid> <rel-path> --as <actor> --role owner` */
export function workpaperRestoreCommand(c: Ctx): number {
  const clientUuid = arg(c, 0, 'client uuid');
  const relativePath = arg(c, 1, 'relative workpaper path');
  const actor = need(c, 'as', '<actor>');
  const actorRole = (opt(c, 'role') ?? 'staff') as WorkpaperRole;
  const mode = (opt(c, 'mode') ?? 'in-place') as WorkpaperRestoreMode;
  const verRaw = opt(c, 'version');
  const version = verRaw !== undefined ? parseIntOpt(verRaw, 'version') : undefined;
  const res = restoreWorkpaperFile({
    dataDir: resolveDataDir(c),
    clientUuid,
    relativePath,
    actor,
    actorRole,
    mode,
    ...(version !== undefined ? { version } : {}),
  });
  return print(c, res, () => `Restored ${res.sourceRelativePath} v${res.restoredFromVersion} -> ${res.restoredRelativePath} (${res.mode})`);
}

/** `sa client add <number> <name> [--kind individual] [--alias prosystem:ID]` */
export function clientAddCommand(c: Ctx): number {
  const clientNumber = arg(c, 0, 'client number');
  const displayName = arg(c, 1, 'display name');
  const entityKind = (opt(c, 'kind') ?? 'individual') as ClientEntityKind;
  const aliasRaw = opt(c, 'alias');
  const externalAliases = aliasRaw && aliasRaw.includes(':')
    ? [{ system: aliasRaw.split(':')[0] as ExternalAliasSystem, externalId: aliasRaw.slice(aliasRaw.indexOf(':') + 1) }]
    : [];
  const rec = registerClient(resolveDataDir(c), { clientNumber, displayName, entityKind, externalAliases });
  return print(c, rec, () => `Registered client ${rec.clientNumber} (${rec.displayName}) uuid=${rec.uuid}`);
}

/** `sa client list` */
export function clientListCommand(c: Ctx): number {
  const rows = listClients(resolveDataDir(c));
  return print(c, rows, () =>
    table(
      ['number', 'name', 'kind', 'uuid'],
      rows.map((r) => [r.clientNumber, r.displayName, r.entityKind, r.uuid]),
    ),
  );
}

/** `sa client link <from-uuid> <to-uuid> --kind <kind> --from <year> [--to <year>] [--pct <0-100>]` */
export function clientLinkCommand(c: Ctx): number {
  const fromClientUuid = arg(c, 0, 'from client uuid');
  const toClientUuid = arg(c, 1, 'to client uuid');
  const kind = need(c, 'kind', '<relationship-kind>') as RelationshipKind;
  const effectiveFromYear = parseIntOpt(opt(c, 'from'), 'from');
  const toRaw = opt(c, 'to');
  const pctRaw = opt(c, 'pct');
  const link = addRelationshipLink(resolveDataDir(c), {
    fromClientUuid,
    toClientUuid,
    kind,
    effectiveFromYear,
    effectiveToYear: toRaw !== undefined ? parseIntOpt(toRaw, 'to') : null,
    ownershipPct: pctRaw !== undefined ? Number(pctRaw) : null,
  });
  return print(c, link, () => `Linked ${link.fromClientUuid} -[${link.kind}]-> ${link.toClientUuid} (${link.effectiveFromYear}..${String(link.effectiveToYear ?? 'open')})`);
}

/** `sa client household <parent-uuid> --year <YYYY>` */
export function clientHouseholdCommand(c: Ctx): number {
  const parentUuid = arg(c, 0, 'parent client uuid');
  const year = parseIntOpt(opt(c, 'year'), 'year', new Date().getUTCFullYear());
  const view = getHouseholdForTaxYear(resolveDataDir(c), parentUuid, year);
  return print(c, view, () => `Household ${view.parent.clientNumber} (TY ${view.taxYear}): ${view.dependents.length} dependent(s)`);
}

/** `sa client consolidated <root-uuid> --year <YYYY>` */
export function clientConsolidatedCommand(c: Ctx): number {
  const rootUuid = arg(c, 0, 'root client uuid');
  const year = parseIntOpt(opt(c, 'year'), 'year', new Date().getUTCFullYear());
  const view = getConsolidatedGroupForTaxYear(resolveDataDir(c), rootUuid, year);
  return print(c, view, () => `Consolidated ${view.root.clientNumber} (TY ${view.taxYear}): ${view.entities.length} entity(ies), ${view.edges.length} edge(s)`);
}
