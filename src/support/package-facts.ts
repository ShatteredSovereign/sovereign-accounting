/** Locates the app's own package.json to report its exact name and version. */
import { dirname, join } from 'node:path';
import { readSmallFile } from './safe-files.ts';

const MAX_PACKAGE_JSON_BYTES = 256 * 1024;
const MAX_WALK_DEPTH = 6;
const SAFE_TOKEN = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,63}$/;

/** Package name/version plus the directory holding package.json (null when not found). */
export interface PackageFacts {
  readonly name: string;
  readonly version: string;
  readonly root: string | null;
}

function safeToken(value: string): string {
  return SAFE_TOKEN.test(value) ? value : 'unknown';
}

function parsePackageJson(text: string): { name: string; version: string } | null {
  try {
    const parsed: unknown = JSON.parse(text);
    if (typeof parsed !== 'object' || parsed === null) return null;
    const rec = parsed as Record<string, unknown>;
    const name = rec['name'];
    const version = rec['version'];
    if (typeof name !== 'string' || typeof version !== 'string') return null;
    return { name, version };
  } catch {
    // intentional-fallback: malformed package metadata degrades to "unknown".
    return null;
  }
}

function readSovereignPackage(dir: string): { name: string; version: string } | null {
  const parsed = parsePackageJson(readSmallFile(join(dir, 'package.json'), MAX_PACKAGE_JSON_BYTES) ?? '');
  return parsed !== null && parsed.name.startsWith('sovereign-') ? parsed : null;
}

/** Walks up from `startDir` to the nearest `sovereign-*` package.json. */
export function findPackageFacts(startDir: string): PackageFacts {
  let dir = startDir;
  for (let depth = 0; depth < MAX_WALK_DEPTH; depth += 1) {
    const parsed = readSovereignPackage(dir);
    if (parsed !== null) return { name: safeToken(parsed.name), version: safeToken(parsed.version), root: dir };
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return { name: 'unknown', version: 'unknown', root: null };
}
