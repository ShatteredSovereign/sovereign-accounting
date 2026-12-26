/**
 * Atomic JSON persistence for 3-layer workspace customization state (FM-006, FM-011, FM-031).
 */
import { join } from 'node:path';
import { fail } from '../core/errors.ts';
import { readJsonFileOrNull, writeJsonAtomic } from '../modules/fs-atomic.ts';
import { createDefaultWorkspaceState, isAccountingBasis, isWindowSyncMode, isWorkspaceViewKind } from './resolver.ts';
import {
  WORKSPACE_SCHEMA_VERSION,
  type AccountantProfile,
  type ClientWorkspaceOverride,
  type MemorizedReportGroup,
  type SavedCustomReport,
  type WorkspaceLayout,
  type WorkspaceStoreState,
} from './types.ts';

const WORKSPACE_FILE = 'workspace-config.json';

function workspaceFilePath(dataDir: string): string {
  return join(dataDir, WORKSPACE_FILE);
}

/** Loads persisted workspace customization state, or returns defaults if absent. */
export function loadWorkspaceState(dataDir: string): WorkspaceStoreState {
  const raw = readJsonFileOrNull(workspaceFilePath(dataDir));
  if (raw === null) return createDefaultWorkspaceState();
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    fail('INVALID_INPUT', 'Corrupt workspace-config.json: expected object');
  }
  const obj = raw as Partial<WorkspaceStoreState>;
  if (obj.schemaVersion !== WORKSPACE_SCHEMA_VERSION || !obj.firmDefaults) {
    fail('INVALID_INPUT', 'Unsupported workspace-config.json schema');
  }
  return {
    schemaVersion: WORKSPACE_SCHEMA_VERSION,
    firmDefaults: obj.firmDefaults,
    accountantProfiles: Array.isArray(obj.accountantProfiles) ? obj.accountantProfiles : [],
    clientOverrides: Array.isArray(obj.clientOverrides) ? obj.clientOverrides : [],
  };
}

/** Persists workspace customization state atomically. */
export function saveWorkspaceState(dataDir: string, state: WorkspaceStoreState): void {
  writeJsonAtomic(workspaceFilePath(dataDir), state);
}

function replaceOrAppend<T>(
  list: readonly T[],
  item: T,
  keyOf: (v: T) => string,
): readonly T[] {
  const target = keyOf(item);
  const filtered = list.filter((x) => keyOf(x) !== target);
  return [...filtered, item];
}

/** Upserts a per-accountant profile (Layer 2) and persists atomically. */
export function upsertAccountantProfile(
  dataDir: string,
  profile: AccountantProfile,
): WorkspaceStoreState {
  if (profile.seatId.trim().length === 0) fail('INVALID_INPUT', 'seatId is required');
  if (!isWindowSyncMode(profile.defaultMode)) fail('INVALID_INPUT', 'Invalid defaultMode');
  for (const v of profile.favoriteViews) {
    if (!isWorkspaceViewKind(v)) fail('INVALID_INPUT', `Invalid favorite view: ${String(v)}`);
  }
  const state = loadWorkspaceState(dataDir);
  const next: WorkspaceStoreState = {
    ...state,
    accountantProfiles: replaceOrAppend(state.accountantProfiles, profile, (p) => p.seatId),
  };
  saveWorkspaceState(dataDir, next);
  return next;
}

/** Upserts a per-client override (Layer 3) and persists atomically. */
export function upsertClientOverride(
  dataDir: string,
  override: ClientWorkspaceOverride,
): WorkspaceStoreState {
  if (override.clientId.trim().length === 0) fail('INVALID_INPUT', 'clientId is required');
  if (override.basis !== undefined && !isAccountingBasis(override.basis)) {
    fail('INVALID_INPUT', 'Invalid accounting basis');
  }
  const state = loadWorkspaceState(dataDir);
  const next: WorkspaceStoreState = {
    ...state,
    clientOverrides: replaceOrAppend(state.clientOverrides, override, (c) => c.clientId),
  };
  saveWorkspaceState(dataDir, next);
  return next;
}

function validateCustomReport(report: SavedCustomReport): void {
  if (report.reportId.trim().length === 0 || report.name.trim().length === 0) {
    fail('INVALID_INPUT', 'reportId and name are required');
  }
  if (!isWorkspaceViewKind(report.view)) fail('INVALID_INPUT', 'Invalid report view');
  if (!isAccountingBasis(report.basis)) fail('INVALID_INPUT', 'Invalid report basis');
}

function buildClientOverrideWithReport(
  existing: ClientWorkspaceOverride | undefined,
  clientId: string,
  report: SavedCustomReport,
): ClientWorkspaceOverride {
  return {
    clientId,
    ...(existing?.basis === undefined ? {} : { basis: existing.basis }),
    ...(existing?.binderPreset === undefined ? {} : { binderPreset: existing.binderPreset }),
    customReports: replaceOrAppend(existing?.customReports ?? [], report, (r) => r.reportId),
    memorizedGroups: existing?.memorizedGroups ?? [],
    updatedAt: new Date().toISOString(),
  };
}

/** Saves a custom report at either firm scope or per-client scope. */
export function saveCustomReport(dataDir: string, report: SavedCustomReport): WorkspaceStoreState {
  validateCustomReport(report);
  const state = loadWorkspaceState(dataDir);
  if (report.scope === 'firm') {
    const next: WorkspaceStoreState = {
      ...state,
      firmDefaults: {
        ...state.firmDefaults,
        customReports: replaceOrAppend(state.firmDefaults.customReports, report, (r) => r.reportId),
      },
    };
    saveWorkspaceState(dataDir, next);
    return next;
  }
  const clientId = report.clientId?.trim() ?? '';
  if (clientId.length === 0) fail('INVALID_INPUT', 'clientId is required for client-scoped custom report');
  const existing = state.clientOverrides.find((c) => c.clientId === clientId);
  return upsertClientOverride(dataDir, buildClientOverrideWithReport(existing, clientId, report));
}

function buildClientOverrideWithGroup(
  existing: ClientWorkspaceOverride | undefined,
  clientId: string,
  group: MemorizedReportGroup,
): ClientWorkspaceOverride {
  return {
    clientId,
    ...(existing?.basis === undefined ? {} : { basis: existing.basis }),
    ...(existing?.binderPreset === undefined ? {} : { binderPreset: existing.binderPreset }),
    customReports: existing?.customReports ?? [],
    memorizedGroups: replaceOrAppend(existing?.memorizedGroups ?? [], group, (g) => g.groupId),
    updatedAt: new Date().toISOString(),
  };
}

/** Saves a memorized report group at either firm scope or per-client scope. */
export function saveMemorizedGroup(
  dataDir: string,
  group: MemorizedReportGroup,
): WorkspaceStoreState {
  if (group.groupId.trim().length === 0 || group.name.trim().length === 0) {
    fail('INVALID_INPUT', 'groupId and name are required');
  }
  const state = loadWorkspaceState(dataDir);
  if (group.scope === 'firm') {
    const next: WorkspaceStoreState = {
      ...state,
      firmDefaults: {
        ...state.firmDefaults,
        memorizedGroups: replaceOrAppend(state.firmDefaults.memorizedGroups, group, (g) => g.groupId),
      },
    };
    saveWorkspaceState(dataDir, next);
    return next;
  }
  const clientId = group.clientId?.trim() ?? '';
  if (clientId.length === 0) fail('INVALID_INPUT', 'clientId is required for client-scoped memorized group');
  const existing = state.clientOverrides.find((c) => c.clientId === clientId);
  return upsertClientOverride(dataDir, buildClientOverrideWithGroup(existing, clientId, group));
}

/** Saves a multi-monitor layout either for an accountant seat or firm-wide (seatId === null). */
export function saveWorkspaceLayout(
  dataDir: string,
  seatId: string | null,
  layout: WorkspaceLayout,
): WorkspaceStoreState {
  if (layout.layoutId.trim().length === 0 || layout.name.trim().length === 0) {
    fail('INVALID_INPUT', 'layoutId and name are required');
  }
  const state = loadWorkspaceState(dataDir);
  if (seatId === null) {
    const next: WorkspaceStoreState = {
      ...state,
      firmDefaults: {
        ...state.firmDefaults,
        layouts: replaceOrAppend(state.firmDefaults.layouts, layout, (l) => l.layoutId),
      },
    };
    saveWorkspaceState(dataDir, next);
    return next;
  }
  const existing = state.accountantProfiles.find((p) => p.seatId === seatId);
  const updated: AccountantProfile = {
    seatId,
    defaultMode: existing?.defaultMode ?? state.firmDefaults.defaultMode,
    favoriteViews: existing?.favoriteViews ?? state.firmDefaults.favoriteViews,
    layouts: replaceOrAppend(existing?.layouts ?? [], layout, (l) => l.layoutId),
    updatedAt: new Date().toISOString(),
  };
  return upsertAccountantProfile(dataDir, updated);
}
