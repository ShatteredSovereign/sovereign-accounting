/**
 * Non-destructive module toggle registry and shared top-bar SuiteContextBus.
 * Toggling a module OFF hides its UI/nav only and never deletes or mutates disk data.
 */
import { join } from 'node:path';
import { fail } from '../core/errors.ts';
import { ensureSafeDir, readJsonFileOrNull, writeJsonAtomic } from './fs-atomic.ts';
import {
  SOVEREIGN_MODULE_CONTRACT,
  type ModuleId,
  type ModuleManifest,
  type ModuleRegistryState,
  type SuiteContextListener,
  type SuiteContextPatch,
  type SuiteContextState,
} from './types.ts';

/** Canonical catalog of bolted-in Sovereign Accounting suite modules. */
export const BUILTIN_MODULES: readonly ModuleManifest[] = [
  {
    contract: SOVEREIGN_MODULE_CONTRACT,
    moduleContractTag: 'sovereign.core-accounting.v1',
    id: 'core-accounting',
    name: 'Core Accounting',
    version: '1.0.0',
    description: 'Double-entry ledger, chart of accounts, reconciliation, and financial statements.',
    required: true,
    defaultEnabled: true,
    navRoutes: ['/', '/transactions', '/reconcile', '/arap', '/reports'],
    dataTables: ['accounts', 'entries', 'proposals', 'source_docs'],
  },
  {
    contract: SOVEREIGN_MODULE_CONTRACT,
    moduleContractTag: 'sovereign.payroll.v1',
    id: 'local-payroll',
    name: 'Local Payroll',
    version: '1.0.0',
    description: 'Zero-subscription local payroll runs, withholding tables, W-2/941/940 worksheets.',
    required: false,
    defaultEnabled: true,
    navRoutes: ['/firm'],
    dataTables: ['payroll_employees', 'payroll_runs'],
  },
  {
    contract: SOVEREIGN_MODULE_CONTRACT,
    moduleContractTag: 'sovereign.fixed-assets.v1',
    id: 'fixed-assets',
    name: 'Fixed Assets',
    version: '1.0.0',
    description: 'MACRS/book depreciation schedules, Section 179, bonus depreciation, and disposals.',
    required: false,
    defaultEnabled: true,
    navRoutes: ['/reports'],
    dataTables: ['fixed_assets'],
  },
  {
    contract: SOVEREIGN_MODULE_CONTRACT,
    moduleContractTag: 'sovereign.time-billing.v1',
    id: 'time-billing',
    name: 'Time & Billing',
    version: '1.0.0',
    description: 'Job/project costing, WIP tracking, time entries, and client billing exports.',
    required: false,
    defaultEnabled: true,
    navRoutes: ['/firm'],
    dataTables: ['costing_jobs', 'time_entries'],
  },
  {
    contract: SOVEREIGN_MODULE_CONTRACT,
    moduleContractTag: 'sovereign.tax-export.v1',
    id: 'tax-export',
    name: 'Tax Export',
    version: '1.0.0',
    description: 'Book-to-tax M-1 bridge, tax handoff packets, Proforma/SALY, and audit bundles.',
    required: false,
    defaultEnabled: true,
    navRoutes: ['/reports', '/firm'],
    dataTables: ['tax_mappings'],
  },
  {
    contract: SOVEREIGN_MODULE_CONTRACT,
    moduleContractTag: 'sovereign.tax-prep.v1',
    id: 'tax-prep',
    name: 'Sovereign Tax Prep',
    version: '1.0.0',
    description: 'Dedicated DIY & CPA federal/state tax preparation, MeF XML export, and Form 8879 e-sign module.',
    required: false,
    defaultEnabled: true,
    navRoutes: ['/reports', '/firm'],
    dataTables: ['tax_returns'],
  },
  {
    contract: SOVEREIGN_MODULE_CONTRACT,
    moduleContractTag: 'sovereign.ai-assistant.v1',
    id: 'ai-assistant',
    name: 'AI Assistant',
    version: '1.0.0',
    description: 'Optional assistant that works on this computer or with your own AI service. Built-in help is available without AI.',
    required: false,
    defaultEnabled: true,
    navRoutes: ['/settings'],
    dataTables: [],
  },
];

const MODULE_MAP: ReadonlyMap<ModuleId, ModuleManifest> = new Map(
  BUILTIN_MODULES.map((m) => [m.id, m]),
);

const VALID_MODULE_IDS: ReadonlySet<string> = new Set(BUILTIN_MODULES.map((m) => m.id));

/** Returns true if the given string is a valid built-in ModuleId. */
export function isModuleId(value: string): value is ModuleId {
  const normalized = value.trim();
  return normalized.length > 0 && VALID_MODULE_IDS.has(normalized);
}

/** Returns the manifest for a built-in module, or throws on unknown id. */
export function getModuleManifest(id: ModuleId): ModuleManifest {
  const manifest = MODULE_MAP.get(id);
  if (manifest === undefined) fail('NOT_FOUND', `Unknown module id: ${id}`);
  return manifest;
}

/** Builds the default enabled map from the built-in module catalog. */
export function buildDefaultEnabledMap(): Record<ModuleId, boolean> {
  return {
    'core-accounting': true,
    'local-payroll': true,
    'fixed-assets': true,
    'time-billing': true,
    'tax-export': true,
    'tax-prep': true,
    'ai-assistant': true,
  };
}

function registryFilePath(dataDir: string): string {
  return join(ensureSafeDir(dataDir), '.sovereign', 'modules.json');
}

/** Loads persisted module toggle state, falling back cleanly to defaults when absent. */
export function loadModuleRegistryState(dataDir: string): ModuleRegistryState {
  const defaults = buildDefaultEnabledMap();
  const persisted = readJsonFileOrNull(registryFilePath(dataDir)) as Partial<ModuleRegistryState> | null;
  if (persisted === null || typeof persisted.enabled !== 'object') {
    return { schemaVersion: '1.0.0', updatedAt: new Date().toISOString(), enabled: defaults };
  }
  const merged: Record<ModuleId, boolean> = { ...defaults };
  const raw = persisted.enabled as Readonly<Record<string, unknown>>;
  for (const manifest of BUILTIN_MODULES) {
    if (manifest.required) {
      merged[manifest.id] = true;
    } else if (Object.hasOwn(raw, manifest.id) && typeof raw[manifest.id] === 'boolean') {
      merged[manifest.id] = raw[manifest.id] as boolean;
    }
  }
  return {
    schemaVersion: '1.0.0',
    updatedAt: typeof persisted.updatedAt === 'string' ? persisted.updatedAt : new Date().toISOString(),
    enabled: merged,
  };
}

/**
 * Toggles a bolted-in module ON or OFF non-destructively.
 * Persists only the UI/nav visibility flag; never deletes or alters any data on disk.
 */
export function setModuleEnabled(dataDir: string, id: ModuleId, enabled: boolean): ModuleRegistryState {
  const manifest = getModuleManifest(id);
  if (manifest.required && !enabled) {
    fail('NOT_ALLOWED', `Cannot disable required module: ${manifest.name}`);
  }
  const current = loadModuleRegistryState(dataDir);
  const nextEnabled: Record<ModuleId, boolean> = { ...current.enabled, [id]: enabled };
  const nextState: ModuleRegistryState = {
    schemaVersion: '1.0.0',
    updatedAt: new Date().toISOString(),
    enabled: nextEnabled,
  };
  writeJsonAtomic(registryFilePath(dataDir), nextState);
  return nextState;
}

/** Returns manifests enriched with their current enabled flag. */
export function listModulesWithState(dataDir: string): readonly (ModuleManifest & { readonly enabled: boolean })[] {
  const state = loadModuleRegistryState(dataDir);
  return BUILTIN_MODULES.map((m) => ({ ...m, enabled: state.enabled[m.id] }));
}

const MIN_TAX_YEAR = 1990;
const MAX_TAX_YEAR = 2100;

/** Validates that a tax year is a finite integer in [1990, 2100]. */
export function validateTaxYear(year: number): number {
  if (!Number.isInteger(year) || year < MIN_TAX_YEAR || year > MAX_TAX_YEAR) {
    fail('INVALID_INPUT', `Tax year must be an integer between ${MIN_TAX_YEAR} and ${MAX_TAX_YEAR}`);
  }
  return year;
}

/** Shared top-bar context bus keeping all active modules synchronized. */
export class SuiteContextBus {
  private state: SuiteContextState;
  private readonly listeners = new Set<SuiteContextListener>();

  constructor(initial: Partial<SuiteContextState> = {}) {
    const year = initial.taxYear === undefined ? new Date().getUTCFullYear() : validateTaxYear(initial.taxYear);
    this.state = {
      activeCompanyId: initial.activeCompanyId ?? null,
      activeCompanyName: initial.activeCompanyName ?? 'No Company Selected',
      activeBooksPath: initial.activeBooksPath ?? null,
      taxYear: year,
      activeSeatId: initial.activeSeatId ?? null,
      activeSeatName: initial.activeSeatName ?? 'Local Owner',
      activeSeatRole: initial.activeSeatRole ?? 'owner',
      updatedAt: new Date().toISOString(),
    };
  }

  /** Returns the current immutable snapshot of the context bus. */
  getState(): SuiteContextState {
    return this.state;
  }

  /** Updates one or more context fields and notifies all subscribed modules. */
  update(patch: SuiteContextPatch): SuiteContextState {
    const nextYear = patch.taxYear === undefined ? this.state.taxYear : validateTaxYear(patch.taxYear);
    this.state = {
      ...this.state,
      ...patch,
      taxYear: nextYear,
      updatedAt: new Date().toISOString(),
    };
    for (const listener of this.listeners) {
      listener(this.state);
    }
    return this.state;
  }

  /** Subscribes a module listener and returns an unsubscribe function. */
  subscribe(listener: SuiteContextListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }
}
