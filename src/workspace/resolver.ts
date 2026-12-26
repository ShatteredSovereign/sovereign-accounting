/**
 * Pure 3-layer workspace customization resolver, pop-out URL parser,
 * and cross-window drill-down event validator (FM-014, FM-026).
 */
import { fail } from '../core/errors.ts';
import {
  WORKSPACE_SCHEMA_VERSION,
  type AccountingBasis,
  type AccountantProfile,
  type ClientWorkspaceOverride,
  type DrillDownEvent,
  type DrillDownKind,
  type FirmWorkspaceDefaults,
  type MemorizedReportGroup,
  type PopoutRouteParams,
  type ResolvedWorkspaceConfig,
  type SavedCustomReport,
  type WindowSyncMode,
  type WorkspaceLayout,
  type WorkspaceStoreState,
  type WorkspaceViewKind,
} from './types.ts';

const VALID_MODES: ReadonlySet<string> = new Set<WindowSyncMode>(['follow', 'pin']);
const VALID_BASES: ReadonlySet<string> = new Set<AccountingBasis>(['accrual', 'cash']);
const VALID_VIEWS: ReadonlySet<string> = new Set<WorkspaceViewKind>([
  'gl',
  'trial-balance',
  'pnl',
  'balance-sheet',
  'reconcile',
  'workpapers',
  'reports',
]);
const VALID_DRILL_KINDS: ReadonlySet<string> = new Set<DrillDownKind>([
  'account',
  'entry',
  'report_line',
  'workpaper',
]);
const FORBIDDEN_KEYS: ReadonlySet<string> = new Set(['__proto__', 'constructor', 'prototype']);

/** Returns true when value is a valid WindowSyncMode. */
export function isWindowSyncMode(value: unknown): value is WindowSyncMode {
  return typeof value === 'string' && VALID_MODES.has(value);
}

/** Returns true when value is a valid AccountingBasis. */
export function isAccountingBasis(value: unknown): value is AccountingBasis {
  return typeof value === 'string' && VALID_BASES.has(value);
}

/** Returns true when value is a valid WorkspaceViewKind. */
export function isWorkspaceViewKind(value: unknown): value is WorkspaceViewKind {
  return typeof value === 'string' && VALID_VIEWS.has(value);
}

/** Built-in Monthly Close multi-monitor layout preset. */
export const DEFAULT_MONTHLY_CLOSE_LAYOUT: WorkspaceLayout = {
  layoutId: 'monthly-close',
  name: 'Monthly Close (4-Window)',
  description: 'GL inspector on Monitor 1, Balance Sheet & P&L on Monitor 2, Bank Rec on Monitor 3.',
  windows: [
    { windowId: 'win-gl', view: 'gl', mode: 'follow', monitorLabel: 'Monitor 1', title: 'General Ledger' },
    { windowId: 'win-bs', view: 'balance-sheet', mode: 'pin', monitorLabel: 'Monitor 2', title: 'Balance Sheet' },
    { windowId: 'win-pnl', view: 'pnl', mode: 'pin', monitorLabel: 'Monitor 2', title: 'Income Statement' },
    { windowId: 'win-rec', view: 'reconcile', mode: 'follow', monitorLabel: 'Monitor 3', title: 'Bank Reconciliation' },
  ],
  createdAt: '2026-01-01T00:00:00.000Z',
};

/** Built-in Firm workspace defaults. */
export function createDefaultWorkspaceState(): WorkspaceStoreState {
  const firmDefaults: FirmWorkspaceDefaults = {
    defaultBasis: 'accrual',
    defaultMode: 'follow',
    defaultBinderPreset: 'monthly_close',
    favoriteViews: ['gl', 'trial-balance', 'balance-sheet', 'pnl'],
    layouts: [DEFAULT_MONTHLY_CLOSE_LAYOUT],
    customReports: [],
    memorizedGroups: [],
  };
  return {
    schemaVersion: WORKSPACE_SCHEMA_VERSION,
    firmDefaults,
    accountantProfiles: [],
    clientOverrides: [],
  };
}

function mergeById<T>(
  base: readonly T[],
  extra: readonly T[],
  keyOf: (item: T) => string,
): readonly T[] {
  const map = new Map<string, T>();
  for (const item of base) map.set(keyOf(item), item);
  for (const item of extra) map.set(keyOf(item), item);
  return [...map.values()];
}

function findAccountantProfile(
  profiles: readonly AccountantProfile[],
  seatId: string,
): AccountantProfile | undefined {
  return profiles.find((p) => p.seatId === seatId);
}

function findClientOverride(
  overrides: readonly ClientWorkspaceOverride[],
  clientId: string,
): ClientWorkspaceOverride | undefined {
  return overrides.find((o) => o.clientId === clientId);
}

/**
 * Resolves the effective workspace configuration using the 3-layer precedence:
 * 1. Firm defaults
 * 2. Per-Accountant profile (layouts, favorites bar, Follow/Pin mode follow the user across clients)
 * 3. Per-Client overrides (basis, binder preset, client custom reports/groups follow the client across preparers)
 */
function resolveAccountantLayer(
  firm: FirmWorkspaceDefaults,
  acct: AccountantProfile | undefined,
): Pick<ResolvedWorkspaceConfig, 'defaultMode' | 'favoriteViews' | 'layouts'> {
  if (!acct) {
    return { defaultMode: firm.defaultMode, favoriteViews: firm.favoriteViews, layouts: firm.layouts };
  }
  return {
    defaultMode: acct.defaultMode,
    favoriteViews: acct.favoriteViews.length > 0 ? acct.favoriteViews : firm.favoriteViews,
    layouts: mergeById(firm.layouts, acct.layouts, (l) => l.layoutId),
  };
}

function resolveClientLayer(
  firm: FirmWorkspaceDefaults,
  client: ClientWorkspaceOverride | undefined,
): Pick<ResolvedWorkspaceConfig, 'basis' | 'binderPreset' | 'customReports' | 'memorizedGroups'> {
  return {
    basis: client?.basis ?? firm.defaultBasis,
    binderPreset: client?.binderPreset ?? firm.defaultBinderPreset,
    customReports: mergeById<SavedCustomReport>(firm.customReports, client?.customReports ?? [], (r) => r.reportId),
    memorizedGroups: mergeById<MemorizedReportGroup>(firm.memorizedGroups, client?.memorizedGroups ?? [], (g) => g.groupId),
  };
}

/** Resolves effective 3-layer workspace configuration (Firm -> Accountant -> Client). */
export function resolveWorkspaceConfig(
  state: WorkspaceStoreState,
  seatId: string,
  clientId: string,
): ResolvedWorkspaceConfig {
  const acct = findAccountantProfile(state.accountantProfiles, seatId);
  const client = findClientOverride(state.clientOverrides, clientId);
  return {
    seatId,
    clientId,
    ...resolveAccountantLayer(state.firmDefaults, acct),
    ...resolveClientLayer(state.firmDefaults, client),
  };
}

/** Builds a pop-out URL for any workspace route with explicit mode (follow|pin). */
export function buildPopoutUrl(
  routePath: string,
  mode: WindowSyncMode,
  options: { readonly view?: WorkspaceViewKind; readonly accountCode?: string } = {},
): string {
  const safePath = routePath.startsWith('/') ? routePath : `/${routePath}`;
  const params = new URLSearchParams();
  params.set('popout', '1');
  params.set('mode', mode);
  if (options.view) params.set('view', options.view);
  if (options.accountCode) params.set('account', options.accountCode);
  return `${safePath}?${params.toString()}`;
}

/** Parses and validates ?popout=1&mode=follow|pin URL query parameters. */
export function parsePopoutParams(searchParams: URLSearchParams): PopoutRouteParams {
  const rawMode = searchParams.get('mode');
  const rawView = searchParams.get('view');
  const rawAcct = (searchParams.get('account') ?? '').trim();
  const result: { popout: boolean; mode: WindowSyncMode; view?: WorkspaceViewKind; accountCode?: string } = {
    popout: searchParams.get('popout') === '1',
    mode: isWindowSyncMode(rawMode) ? rawMode : 'follow',
  };
  if (isWorkspaceViewKind(rawView)) result.view = rawView;
  if (rawAcct.length > 0) result.accountCode = rawAcct;
  return result;
}

function rejectForbiddenKeys(obj: Record<string, unknown>): void {
  for (const key of Object.keys(obj)) {
    if (FORBIDDEN_KEYS.has(key)) {
      fail('INVALID_INPUT', `Forbidden key in drill-down payload: ${key}`);
    }
  }
}

function optTrimmedStr(obj: Record<string, unknown>, key: string): string | undefined {
  const val = obj[key];
  if (typeof val !== 'string') return undefined;
  const trimmed = val.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function assertPlainDrillObject(raw: unknown): Record<string, unknown> {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    fail('INVALID_INPUT', 'Drill-down event must be a plain object');
  }
  const obj = raw as Record<string, unknown>;
  rejectForbiddenKeys(obj);
  return obj;
}

function optionalDrillFields(obj: Record<string, unknown>): Pick<DrillDownEvent, 'accountCode' | 'entryId' | 'period'> {
  const accountCode = optTrimmedStr(obj, 'accountCode');
  const entryId = optTrimmedStr(obj, 'entryId');
  const period = optTrimmedStr(obj, 'period');
  return {
    ...(accountCode === undefined ? {} : { accountCode }),
    ...(entryId === undefined ? {} : { entryId }),
    ...(period === undefined ? {} : { period }),
  };
}

/** Validates and normalizes an incoming cross-window DrillDownEvent (fail-closed). */
export function validateDrillDownEvent(raw: unknown): DrillDownEvent {
  const obj = assertPlainDrillObject(raw);
  const kind = optTrimmedStr(obj, 'kind');
  if (!kind || !VALID_DRILL_KINDS.has(kind)) {
    fail('INVALID_INPUT', `Invalid drill-down kind: ${String(obj['kind'])}`);
  }
  const clientId = optTrimmedStr(obj, 'clientId');
  const sourceWindowId = optTrimmedStr(obj, 'sourceWindowId');
  if (!clientId || !sourceWindowId) {
    fail('INVALID_INPUT', 'Drill-down event requires clientId and sourceWindowId');
  }
  return {
    kind: kind as DrillDownKind,
    clientId,
    sourceWindowId,
    timestamp: optTrimmedStr(obj, 'timestamp') ?? new Date().toISOString(),
    ...optionalDrillFields(obj),
  };
}
