/**
 * Business-type presets for guided onboarding (CPA firm, full-charge bookkeeping,
 * construction / job costing, and small business).
 */
import { fail } from '../core/errors.ts';
import type { BusinessPresetConfig, BusinessPresetId } from './types.ts';

const PRESET_LIST: readonly BusinessPresetConfig[] = [
  {
    id: 'cpa_firm',
    label: 'CPA / Tax & Assurance Firm',
    description: 'Multi-client practice with tax workpapers, IRC §7216 controls, SALY rollforwards, and preparer sign-off.',
    entityLabel: 'Client / Engagement',
    recommendedModules: ['tax-export', 'tax-prep', 'time-billing', 'local-payroll'],
    requires7216Disclosure: true,
    defaultViewDensity: 'cpa',
  },
  {
    id: 'bookkeeping_firm',
    label: 'Full-Charge Bookkeeping Firm',
    description: 'Monthly bank reconciliations, AP/AR, payroll releases, and cryptographic period-close approvals.',
    entityLabel: 'Client / Account',
    recommendedModules: ['time-billing', 'local-payroll', 'tax-export'],
    requires7216Disclosure: true,
    defaultViewDensity: 'standard',
  },
  {
    id: 'construction_job_costing',
    label: 'Construction & Job Costing',
    description: 'Project-based WIP, job cost tracking, retainage, subcontractor 1099s, and certified payroll.',
    entityLabel: 'Job / Project',
    recommendedModules: ['time-billing', 'local-payroll'],
    requires7216Disclosure: false,
    defaultViewDensity: 'standard',
  },
  {
    id: 'small_business',
    label: 'Small Business / Solo Operator',
    description: 'Streamlined everyday books, bank intake, invoicing, and CPA-ready year-end tax packets.',
    entityLabel: 'Business / Account',
    recommendedModules: ['tax-export'],
    requires7216Disclosure: false,
    defaultViewDensity: 'guided',
  },
];

const PRESET_MAP: ReadonlyMap<string, BusinessPresetConfig> = new Map(
  PRESET_LIST.map((preset) => [preset.id, preset]),
);

/** Lists all supported business-type onboarding presets. */
export function listBusinessPresets(): readonly BusinessPresetConfig[] {
  return PRESET_LIST;
}

/** Returns true when value is a valid `BusinessPresetId`. */
export function isValidBusinessPreset(value: string): value is BusinessPresetId {
  return value.length > 0 && PRESET_MAP.has(value);
}

/** Returns the preset configuration for `id`, throwing on unknown values. */
export function getBusinessPreset(id: string): BusinessPresetConfig {
  const preset = PRESET_MAP.get(id);
  if (preset === undefined) {
    fail('INVALID_INPUT', `unknown business preset: "${id}"`);
  }
  return preset;
}
