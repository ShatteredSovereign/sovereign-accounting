export const INSTALLER_VERSION_FILE: 'installer-version.json';
export const SETUP_FILE: 'setup.json';
export const LICENSE_FILE: 'license-activation.json';
export const DATA_DIR: 'data';

export function protectedPaths(root: string): string[];

export function snapshotUserData(
  installRoot: string,
  localAppRoot?: string,
): Record<string, string | null>;

export function preserveOrWriteSetup(input: {
  installRoot: string;
  localAppRoot?: string;
  mode?: string;
  sharedFolder?: string | null;
  installedAt?: string;
}): { wroteSetup: boolean; setupPath: string | null };

export function buildInstallerVersionJson(input: {
  tag: string;
  version: string;
  installedAt?: string;
}): { tag: string; version: string; installedAt: string };

export function runPostInstall(input: {
  installRoot: string;
  localAppRoot?: string;
  tag: string;
  version: string;
  mode?: string;
  sharedFolder?: string | null;
  installedAt?: string;
}): {
  setup: { wroteSetup: boolean; setupPath: string | null };
  version: { tag: string; version: string; installedAt: string };
};
