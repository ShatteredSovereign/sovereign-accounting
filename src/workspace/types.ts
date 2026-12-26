/**
 * Multi-Monitor Pop-Out Workspace, Cross-Window Drill-Down,
 * 3-Layer Customization (Firm -> Accountant -> Client), and Command Palette types.
 */

/** Schema version for persisted workspace customization state. */
export const WORKSPACE_SCHEMA_VERSION = 'sovereign.workspace.v1' as const;

/** BroadcastChannel name used for cross-window drill-down synchronization. */
export const DRILLDOWN_CHANNEL_NAME = 'sovereign-drilldown-v1' as const;

/** Sync behavior for a pop-out or main workspace window. */
export type WindowSyncMode = 'follow' | 'pin';

/** Accounting basis for reports and client defaults. */
export type AccountingBasis = 'accrual' | 'cash';

/** Views that can be popped out onto secondary monitors or favorited. */
export type WorkspaceViewKind =
  | 'gl'
  | 'trial-balance'
  | 'pnl'
  | 'balance-sheet'
  | 'reconcile'
  | 'workpapers'
  | 'reports';

/** Structured drill-down target kinds broadcast between windows. */
export type DrillDownKind = 'account' | 'entry' | 'report_line' | 'workpaper';

/** Structured cross-window drill-down event payload. */
export interface DrillDownEvent {
  readonly kind: DrillDownKind;
  readonly clientId: string;
  readonly accountCode?: string;
  readonly entryId?: string;
  readonly period?: string;
  readonly sourceWindowId: string;
  readonly timestamp: string;
}

/** One window entry inside a saved multi-monitor layout. */
export interface SavedWindowSpec {
  readonly windowId: string;
  readonly view: WorkspaceViewKind;
  readonly mode: WindowSyncMode;
  readonly monitorLabel?: string;
  readonly title: string;
}

/** Saved multi-monitor workspace layout preset (e.g. Monthly Close). */
export interface WorkspaceLayout {
  readonly layoutId: string;
  readonly name: string;
  readonly description: string;
  readonly windows: readonly SavedWindowSpec[];
  readonly createdAt: string;
}

/** Saved custom report definition (firm-wide or per-client). */
export interface SavedCustomReport {
  readonly reportId: string;
  readonly name: string;
  readonly view: WorkspaceViewKind;
  readonly scope: 'firm' | 'client';
  readonly clientId?: string;
  readonly basis: AccountingBasis;
  readonly fromDate?: string;
  readonly toDate?: string;
  readonly comparativePriorPeriod: boolean;
  readonly accountFilter?: string;
  readonly classFilter?: string;
  readonly createdAt: string;
}

/** Memorized group of saved reports that can be opened or exported together. */
export interface MemorizedReportGroup {
  readonly groupId: string;
  readonly name: string;
  readonly scope: 'firm' | 'client';
  readonly clientId?: string;
  readonly reportIds: readonly string[];
  readonly binderPreset?: string;
  readonly createdAt: string;
}

/** Layer 1: Firm-wide default workspace settings. */
export interface FirmWorkspaceDefaults {
  readonly defaultBasis: AccountingBasis;
  readonly defaultMode: WindowSyncMode;
  readonly defaultBinderPreset: string;
  readonly favoriteViews: readonly WorkspaceViewKind[];
  readonly layouts: readonly WorkspaceLayout[];
  readonly customReports: readonly SavedCustomReport[];
  readonly memorizedGroups: readonly MemorizedReportGroup[];
}

/** Layer 2: Per-accountant profile (follows the user across every client). */
export interface AccountantProfile {
  readonly seatId: string;
  readonly defaultMode: WindowSyncMode;
  readonly favoriteViews: readonly WorkspaceViewKind[];
  readonly layouts: readonly WorkspaceLayout[];
  readonly updatedAt: string;
}

/** Layer 3: Per-client overrides (follows the client across every preparer). */
export interface ClientWorkspaceOverride {
  readonly clientId: string;
  readonly basis?: AccountingBasis;
  readonly binderPreset?: string;
  readonly customReports: readonly SavedCustomReport[];
  readonly memorizedGroups: readonly MemorizedReportGroup[];
  readonly updatedAt: string;
}

/** Effective resolved workspace configuration for one (seat, client) pair. */
export interface ResolvedWorkspaceConfig {
  readonly seatId: string;
  readonly clientId: string;
  readonly defaultMode: WindowSyncMode;
  readonly basis: AccountingBasis;
  readonly binderPreset: string;
  readonly favoriteViews: readonly WorkspaceViewKind[];
  readonly layouts: readonly WorkspaceLayout[];
  readonly customReports: readonly SavedCustomReport[];
  readonly memorizedGroups: readonly MemorizedReportGroup[];
}

/** Persisted workspace store document. */
export interface WorkspaceStoreState {
  readonly schemaVersion: typeof WORKSPACE_SCHEMA_VERSION;
  readonly firmDefaults: FirmWorkspaceDefaults;
  readonly accountantProfiles: readonly AccountantProfile[];
  readonly clientOverrides: readonly ClientWorkspaceOverride[];
}

/** Parsed pop-out URL parameters. */
export interface PopoutRouteParams {
  readonly popout: boolean;
  readonly mode: WindowSyncMode;
  readonly view?: WorkspaceViewKind;
  readonly accountCode?: string;
}

/** Command palette result item kind. */
export type CommandPaletteItemKind =
  | 'client'
  | 'account'
  | 'report'
  | 'custom_report'
  | 'help'
  | 'action';

/** Single search result returned to the Ctrl+K Command Palette. */
export interface CommandPaletteItem {
  readonly kind: CommandPaletteItemKind;
  readonly id: string;
  readonly title: string;
  readonly subtitle: string;
  readonly href: string;
  readonly clientId?: string;
  readonly popoutView?: WorkspaceViewKind;
}
