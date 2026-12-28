export const SETUP_SCHEMA_VERSION: 'sovereign.suite-setup.v1';
export const SETUP_MODES: readonly ['main-firm', 'join-firm'];

export interface SuiteSetupJson {
  readonly schemaVersion: string;
  readonly mode: string;
  readonly sharedFolder: string | null;
  readonly installedAt: string;
}

export function validateSetupJson(
  value: unknown,
): { ok: true; setup: SuiteSetupJson } | { ok: false; error: string };

export function buildSetupJson(input: {
  mode: string;
  sharedFolder?: string | null;
  installedAt?: string;
}): SuiteSetupJson;
