/** Public entry point for Multi-Monitor Pop-Out Workspace, 3-Layer Customization, and Command Palette. */
export {
  WORKSPACE_SCHEMA_VERSION,
  DRILLDOWN_CHANNEL_NAME,
  type WindowSyncMode,
  type AccountingBasis,
  type WorkspaceViewKind,
  type DrillDownKind,
  type DrillDownEvent,
  type SavedWindowSpec,
  type WorkspaceLayout,
  type SavedCustomReport,
  type MemorizedReportGroup,
  type FirmWorkspaceDefaults,
  type AccountantProfile,
  type ClientWorkspaceOverride,
  type ResolvedWorkspaceConfig,
  type WorkspaceStoreState,
  type PopoutRouteParams,
  type CommandPaletteItemKind,
  type CommandPaletteItem,
} from './types.ts';
export {
  DEFAULT_MONTHLY_CLOSE_LAYOUT,
  isWindowSyncMode,
  isAccountingBasis,
  isWorkspaceViewKind,
  createDefaultWorkspaceState,
  resolveWorkspaceConfig,
  buildPopoutUrl,
  parsePopoutParams,
  validateDrillDownEvent,
} from './resolver.ts';
export {
  searchCommandPalette,
  type PaletteClientEntry,
  type PaletteAccountEntry,
  type CommandPaletteSearchInput,
} from './palette.ts';
export {
  loadWorkspaceState,
  saveWorkspaceState,
  upsertAccountantProfile,
  upsertClientOverride,
  saveCustomReport,
  saveMemorizedGroup,
  saveWorkspaceLayout,
} from './store.ts';
