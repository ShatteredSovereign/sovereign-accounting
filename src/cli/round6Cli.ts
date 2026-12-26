/**
 * Round 6 CLI handlers: Engagement Binder Export, Client-Level ACLs & Snooping Alerts,
 * and 3-Layer Workspace Customization Resolution.
 */
import { resolve } from 'node:path';
import {
  createAccessRequest,
  decideAccessRequest,
  detectSnoopingAlerts,
  isAccessGrantScope,
  isClientAccessTier,
  loadClientAclState,
  readClientAccessAudit,
  setClientAclPolicy,
  verifyClientAccessAuditChain,
} from '../acl/index.ts';
import { exportEngagementBinder, isBinderPresetId } from '../binder/index.ts';
import { loadWorkspaceState, resolveWorkspaceConfig } from '../workspace/index.ts';
import { EXCHANGE_NO_BOOKS, EXCHANGE_USAGE } from './exchangeCli.ts';
export { EXCHANGE_USAGE };
import { UsageError, json, table, type Ctx, type Io } from './context.ts';
export { lockCommand } from './lockCli.ts';

function strOpt(opts: Ctx['opts'], key: string): string {
  const v = opts[key];
  return typeof v === 'string' ? v.trim() : '';
}

function needOpt(opts: Ctx['opts'], key: string, hint: string): string {
  const v = strOpt(opts, key);
  if (v.length === 0) throw new UsageError(`missing --${key} ${hint}`);
  return v;
}

function dataDirOf(opts: Ctx['opts']): string {
  return resolve(strOpt(opts, 'data-dir') || strOpt(opts, 'dir') || '.');
}

function formatBinderText(result: ReturnType<typeof exportEngagementBinder>): string {
  return [
    `Exported Engagement Binder (${result.manifest.presetLabel}) to ${result.outDir}`,
    `  Workbook: ${result.workbookPath}`,
    `  HTML:     ${result.htmlBinderPath}`,
    `  Manifest: ${result.manifestPath} (${result.manifest.files.length} files hashed)`,
  ].join('\n');
}

/** Handles `sa binder export --client <id> --period <YYYY-MM> --preset <id> --out <dir>`. */
export function binderExportCommand(c: Ctx): number {
  const periodLabel = needOpt(c.opts, 'period', 'YYYY-MM');
  const rawPreset = strOpt(c.opts, 'preset') || 'monthly_close';
  if (!isBinderPresetId(rawPreset)) throw new UsageError(`invalid --preset ${rawPreset}`);
  const asOf = strOpt(c.opts, 'as-of');
  const result = exportEngagementBinder({
    books: c.books,
    clientId: strOpt(c.opts, 'client') || 'default',
    clientName: strOpt(c.opts, 'name') || c.books.status().name,
    periodLabel,
    outDir: needOpt(c.opts, 'out', '<dir>'),
    preset: rawPreset,
    basis: c.opts['cash-basis'] === true ? 'cash' : 'accrual',
    ...(asOf ? { asOf } : {}),
  });
  c.io.out(c.opts.json ? json(result) : formatBinderText(result));
  return 0;
}

/** Handles `sa acl set --client <id> --tier <standard|assigned_only|partner_only> [--assigned a,b]`. */
export function aclSetNoBooks(_args: readonly string[], opts: Ctx['opts'], io: Io): number {
  const clientId = needOpt(opts, 'client', '<clientId>');
  const tier = needOpt(opts, 'tier', 'standard|assigned_only|partner_only');
  if (!isClientAccessTier(tier)) throw new UsageError(`invalid --tier ${tier}`);
  const assignedRaw = strOpt(opts, 'assigned');
  const assignedSeatIds = assignedRaw.length > 0 ? assignedRaw.split(',').map((s) => s.trim()).filter(Boolean) : [];
  const actorSeatId = strOpt(opts, 'as') || 'owner';
  const state = setClientAclPolicy(dataDirOf(opts), {
    clientId,
    tier,
    assignedSeatIds,
    actorSeatId,
  });
  io.out(opts.json ? json(state) : `Updated ACL for ${clientId}: tier=${tier}, assigned=[${assignedSeatIds.join(', ')}]`);
  return 0;
}

/** Handles `sa acl request --client <id> --seat <seatId> --reason <text>`. */
export function aclRequestNoBooks(_args: readonly string[], opts: Ctx['opts'], io: Io): number {
  const clientId = needOpt(opts, 'client', '<clientId>');
  const seatId = needOpt(opts, 'seat', '<seatId>');
  const reason = needOpt(opts, 'reason', '<reason>');
  const seatName = strOpt(opts, 'name') || seatId;
  const res = createAccessRequest(dataDirOf(opts), { seatId, seatName, clientId, reason });
  io.out(opts.json ? json(res.request) : `Created access request ${res.request.requestId} for ${clientId} (pending)`);
  return 0;
}

/** Handles `sa acl decide --request <id> --decision <approve|deny> [--scope session|24h|client|permanent]`. */
export function aclDecideNoBooks(_args: readonly string[], opts: Ctx['opts'], io: Io): number {
  const requestId = needOpt(opts, 'request', '<requestId>');
  const decision = needOpt(opts, 'decision', 'approve|deny');
  if (decision !== 'approve' && decision !== 'deny') throw new UsageError('invalid --decision (approve|deny)');
  const rawScope = strOpt(opts, 'scope') || 'session';
  if (!isAccessGrantScope(rawScope)) throw new UsageError(`invalid --scope ${rawScope}`);
  const actorSeatId = strOpt(opts, 'as') || 'owner';
  const actorRole = strOpt(opts, 'role') || 'partner';
  const res = decideAccessRequest(dataDirOf(opts), {
    requestId,
    decision,
    scope: rawScope,
    actorSeatId,
    actorRole,
  });
  io.out(opts.json ? json(res) : `Access request ${requestId} ${res.request.status}${res.grant ? ` (grant ${res.grant.grantId})` : ''}`);
  return 0;
}

/** Handles `sa acl alerts` (verifies audit chain and lists deterministic snooping alerts). */
export function aclAlertsNoBooks(_args: readonly string[], opts: Ctx['opts'], io: Io): number {
  const dir = dataDirOf(opts);
  const state = loadClientAclState(dir);
  const entries = readClientAccessAudit(dir);
  const chain = verifyClientAccessAuditChain(dir);
  const alerts = detectSnoopingAlerts(entries, state);
  io.out(
    opts.json
      ? json({ chain, alerts })
      : [
          `Client-Access Audit Chain: ${chain.valid ? 'VALID' : 'BROKEN'} (${chain.count} entries)`,
          alerts.length === 0
            ? 'Snooping alerts: none'
            : table(['severity', 'kind', 'seat', 'workstation', 'message'], alerts.map((a) => [a.severity, a.kind, a.seatId, a.workstation, a.message])),
        ].join('\n'),
  );
  return chain.valid ? 0 : 1;
}

/** Handles `sa workspace resolve --seat <seatId> --client <clientId>`. */
export function workspaceResolveNoBooks(_args: readonly string[], opts: Ctx['opts'], io: Io): number {
  const seatId = strOpt(opts, 'seat') || 'owner';
  const clientId = strOpt(opts, 'client') || 'default';
  const state = loadWorkspaceState(dataDirOf(opts));
  const resolved = resolveWorkspaceConfig(state, seatId, clientId);
  io.out(
    opts.json
      ? json(resolved)
      : `Workspace (${seatId} / ${clientId}): mode=${resolved.defaultMode}, basis=${resolved.basis}, preset=${resolved.binderPreset}, layouts=${resolved.layouts.length}, customReports=${resolved.customReports.length}`,
  );
  return 0;
}

/** No-books Round 6 CLI commands. */
export const ROUND6_NO_BOOKS: readonly (readonly [string, (args: readonly string[], opts: Ctx['opts'], io: Io) => number])[] = [
  ['acl set', aclSetNoBooks],
  ['acl request', aclRequestNoBooks],
  ['acl decide', aclDecideNoBooks],
  ['acl alerts', aclAlertsNoBooks],
  ['workspace resolve', workspaceResolveNoBooks],
  ...EXCHANGE_NO_BOOKS,
];
