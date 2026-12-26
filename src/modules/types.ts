/**
 * Unified Suite Shell & Module Contract (sovereign.module.v1).
 * Defines bolted-in module manifests, non-destructive toggle state, and the shared top-bar context bus.
 */

/** Canonical contract version for Sovereign Accounting bolted-in modules. */
export const SOVEREIGN_MODULE_CONTRACT = 'sovereign.module.v1';

/** Identifier for each built-in module in the Sovereign Accounting suite. */
export type ModuleId =
  | 'core-accounting'
  | 'local-payroll'
  | 'fixed-assets'
  | 'time-billing'
  | 'tax-export'
  | 'tax-prep'
  | 'ai-assistant';

/** Declarative manifest for a bolted-in suite module. */
export interface ModuleManifest {
  readonly contract: typeof SOVEREIGN_MODULE_CONTRACT;
  readonly moduleContractTag: string;
  readonly id: ModuleId;
  readonly name: string;
  readonly version: string;
  readonly description: string;
  readonly required: boolean;
  readonly defaultEnabled: boolean;
  readonly navRoutes: readonly string[];
  readonly dataTables: readonly string[];
}

/** Persisted on/off state for suite modules (UI visibility only; never deletes data). */
export interface ModuleRegistryState {
  readonly schemaVersion: '1.0.0';
  readonly updatedAt: string;
  readonly enabled: Readonly<Record<ModuleId, boolean>>;
}

/** Active seat role carried on the shared top-bar context bus. */
export type ContextSeatRole =
  | 'owner'
  | 'partner'
  | 'manager'
  | 'preparer'
  | 'reviewer'
  | 'bookkeeper'
  | 'read-only';

/** Shared top-bar context state broadcast to every active module. */
export interface SuiteContextState {
  readonly activeCompanyId: string | null;
  readonly activeCompanyName: string;
  readonly activeBooksPath: string | null;
  readonly taxYear: number;
  readonly activeSeatId: string | null;
  readonly activeSeatName: string;
  readonly activeSeatRole: ContextSeatRole;
  readonly updatedAt: string;
}

/** Partial update accepted by SuiteContextBus.update(). */
export interface SuiteContextPatch {
  readonly activeCompanyId?: string | null;
  readonly activeCompanyName?: string;
  readonly activeBooksPath?: string | null;
  readonly taxYear?: number;
  readonly activeSeatId?: string | null;
  readonly activeSeatName?: string;
  readonly activeSeatRole?: ContextSeatRole;
}

/** Listener notified whenever the shared suite context changes. */
export type SuiteContextListener = (state: SuiteContextState) => void;
