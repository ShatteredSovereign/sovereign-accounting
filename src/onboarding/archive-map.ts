/**
 * Read-only legacy client/job archive folder scanner & matcher.
 * Reuses `matchArchiveFolders` from `src/client-graph/folder-matcher.ts` and enforces
 * symlink rejection and realpath containment (FM-008, FM-031).
 */
import { existsSync, lstatSync, readdirSync, realpathSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import { hasControlChars } from '../backup/fs-safe.ts';
import { loadClientGraph, matchArchiveFolders } from '../client-graph/index.ts';
import { fail } from '../core/errors.ts';
import type { ArchiveMappingConfig } from './types.ts';

/** Options for `scanAndMapLegacyArchive`. */
export interface ScanLegacyArchiveOptions {
  /** Optional simple capture-group regex extracting a client number from a folder name. */
  readonly customPattern?: string;
  /** Optional ISO timestamp override for deterministic tests. */
  readonly mappedAt?: string;
}

function validateArchiveRoot(archiveRootDir: string): string {
  const trimmed = archiveRootDir.trim();
  if (trimmed.length === 0 || hasControlChars(trimmed)) {
    fail('INVALID_INPUT', 'archiveRootDir must be a valid non-empty path without control characters');
  }
  const resolved = resolve(trimmed);
  if (!existsSync(resolved)) {
    fail('NOT_FOUND', `archive root directory does not exist: "${archiveRootDir}"`);
  }
  const st = lstatSync(resolved);
  if (st.isSymbolicLink() || !st.isDirectory()) {
    fail('NOT_ALLOWED', `archive root must be a real non-symlink directory: "${archiveRootDir}"`);
  }
  return realpathSync(resolved);
}

function collectSafeSubdirs(realRoot: string): { folderNames: string[]; skippedSymlinks: string[] } {
  const prefix = realRoot.endsWith(sep) ? realRoot : `${realRoot}${sep}`;
  const entries = readdirSync(realRoot, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
  const folderNames: string[] = [];
  const skippedSymlinks: string[] = [];

  for (const entry of entries) {
    const childPath = join(realRoot, entry.name);
    const childStat = lstatSync(childPath);
    if (childStat.isSymbolicLink()) {
      skippedSymlinks.push(entry.name);
      continue;
    }
    if (!childStat.isDirectory()) continue;
    const realChild = realpathSync(childPath);
    if (!realChild.startsWith(prefix)) {
      skippedSymlinks.push(entry.name);
      continue;
    }
    folderNames.push(entry.name);
  }
  return { folderNames, skippedSymlinks };
}

/**
 * Scans `archiveRootDir` read-only (never writes, never follows symlinks) and previews
 * how legacy folders map to clients registered in `dataDir`.
 */
export function scanAndMapLegacyArchive(
  dataDir: string,
  archiveRootDir: string,
  options: ScanLegacyArchiveOptions = {},
): ArchiveMappingConfig {
  const realRoot = validateArchiveRoot(archiveRootDir);
  const { folderNames, skippedSymlinks } = collectSafeSubdirs(realRoot);
  const graph = loadClientGraph(dataDir);
  const preview = matchArchiveFolders(
    graph.clients,
    folderNames,
    options.customPattern === undefined ? {} : { customPattern: options.customPattern },
  );
  return {
    archiveRootDir: realRoot,
    ...(options.customPattern?.trim() ? { customPattern: options.customPattern.trim() } : {}),
    readOnly: true,
    mappedAt: options.mappedAt ?? new Date().toISOString(),
    matchedFolders: preview.matched,
    ambiguousFolders: preview.ambiguous,
    unmatchedFolders: preview.unmatched,
    skippedSymlinks,
  };
}
