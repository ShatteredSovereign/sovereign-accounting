/**
 * setup.json schema for the Windows Sovereign Suite installer.
 * Written to %LOCALAPPDATA%\SovereignSuite\setup.json after setup.
 */

export const SETUP_SCHEMA_VERSION = 'sovereign.suite-setup.v1';
export const SETUP_MODES = Object.freeze(['main-firm', 'join-firm']);

/**
 * @param {unknown} value
 * @returns {{ ok: true, setup: { schemaVersion: string, mode: string, sharedFolder: string | null, installedAt: string } } | { ok: false, error: string }}
 */
export function validateSetupJson(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return { ok: false, error: 'setup.json must be an object' };
  }
  const rec = /** @type {Record<string, unknown>} */ (value);
  if (rec['schemaVersion'] !== SETUP_SCHEMA_VERSION) {
    return { ok: false, error: 'schemaVersion must be sovereign.suite-setup.v1' };
  }
  if (typeof rec['mode'] !== 'string' || !SETUP_MODES.includes(rec['mode'])) {
    return { ok: false, error: 'mode must be main-firm or join-firm' };
  }
  const folder = rec['sharedFolder'];
  if (folder !== null && typeof folder !== 'string') {
    return { ok: false, error: 'sharedFolder must be a string or null' };
  }
  if (typeof folder === 'string' && folder.includes('\0')) {
    return { ok: false, error: 'sharedFolder must not contain NUL' };
  }
  if (typeof rec['installedAt'] !== 'string' || rec['installedAt'].trim().length === 0) {
    return { ok: false, error: 'installedAt must be a non-empty string' };
  }
  return {
    ok: true,
    setup: {
      schemaVersion: SETUP_SCHEMA_VERSION,
      mode: rec['mode'],
      sharedFolder: folder === null || folder.trim() === '' ? null : folder,
      installedAt: rec['installedAt'],
    },
  };
}

/**
 * @param {{ mode: string, sharedFolder?: string | null, installedAt?: string }} input
 */
export function buildSetupJson(input) {
  const candidate = {
    schemaVersion: SETUP_SCHEMA_VERSION,
    mode: input.mode,
    sharedFolder: input.sharedFolder ?? null,
    installedAt: input.installedAt ?? new Date().toISOString(),
  };
  const checked = validateSetupJson(candidate);
  if (!checked.ok) {
    throw new Error(checked.error);
  }
  return checked.setup;
}
