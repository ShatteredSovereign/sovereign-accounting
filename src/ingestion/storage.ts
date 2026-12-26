/**
 * Configurable Data Folder and in-place read-only Workpaper Mounts.
 * Keeps user data cleanly outside the application install directory so upgrades never overwrite data.
 */
import { randomUUID } from 'node:crypto';
import { existsSync, lstatSync, realpathSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fail } from '../core/errors.ts';
import { ensureSafeDir, readJsonFileOrNull, writeJsonAtomic } from '../modules/fs-atomic.ts';
import type { StorageConfig, WorkpaperMount } from './types.ts';

function storageConfigPath(dataDir: string): string {
  return join(ensureSafeDir(dataDir), '.sovereign', 'storage.json');
}

/** Resolves the user-chosen Data Folder from explicit flag, optional env value, or fallback dir. */
export function resolveUserDataDir(
  explicitDir: string | undefined,
  fallbackDir: string,
  envDir?: string,
): string {
  const first = explicitDir?.trim() ?? '';
  const second = envDir?.trim() ?? '';
  const chosen = first.length > 0 ? first : second.length > 0 ? second : fallbackDir;
  return ensureSafeDir(resolve(chosen));
}

/** Loads persisted storage configuration for a Data Folder. */
export function loadStorageConfig(dataDir: string): StorageConfig {
  const safeDir = ensureSafeDir(dataDir);
  const persisted = readJsonFileOrNull(storageConfigPath(safeDir)) as StorageConfig | null;
  if (persisted !== null) return persisted;
  return {
    schemaVersion: '1.0.0',
    dataDir: safeDir,
    workpaperMounts: [],
    updatedAt: new Date().toISOString(),
  };
}

/** Validates and registers an in-place read-only Workpaper Mount (rejecting symlinks, FM-031). */
export function addWorkpaperMount(
  dataDir: string,
  input: { readonly label: string; readonly rootPath: string },
): WorkpaperMount {
  const label = input.label.trim();
  if (label.length === 0) fail('INVALID_INPUT', 'Workpaper mount label is required');
  const abs = resolve(input.rootPath.trim());
  if (!existsSync(abs)) fail('NOT_FOUND', `Workpaper mount path does not exist: ${abs}`);
  const st = lstatSync(abs);
  if (st.isSymbolicLink() || !st.isDirectory()) {
    fail('NOT_ALLOWED', `Workpaper mount must be a real directory, not a symlink: ${abs}`);
  }
  const realRoot = realpathSync(abs);
  const cfg = loadStorageConfig(dataDir);
  const existing = cfg.workpaperMounts.find((m) => m.rootPath === realRoot);
  if (existing !== undefined) return existing;
  const mount: WorkpaperMount = {
    id: `mnt-${randomUUID().slice(0, 8)}`,
    label,
    rootPath: realRoot,
    readOnly: true,
    addedAt: new Date().toISOString(),
  };
  writeJsonAtomic(storageConfigPath(dataDir), {
    ...cfg,
    workpaperMounts: [...cfg.workpaperMounts, mount],
    updatedAt: new Date().toISOString(),
  });
  return mount;
}

/** Removes a read-only Workpaper Mount without touching any files inside the mounted folder. */
export function removeWorkpaperMount(dataDir: string, mountId: string): boolean {
  const cfg = loadStorageConfig(dataDir);
  const next = cfg.workpaperMounts.filter((m) => m.id !== mountId);
  if (next.length === cfg.workpaperMounts.length) return false;
  writeJsonAtomic(storageConfigPath(dataDir), {
    ...cfg,
    workpaperMounts: next,
    updatedAt: new Date().toISOString(),
  });
  return true;
}
