/**
 * Sibling Sovereign Suite Web UI Catalog, Loopback Endpoint Registry & Health Prober.
 * Allows sovereign-accounting to embed and reverse-proxy full sibling module UIs
 * strictly over 127.0.0.1/localhost with fail-closed SSRF guards (FM-001, FM-006, FM-026, FM-029).
 */
import { request as httpRequest } from 'node:http';
import { join } from 'node:path';
import { fail } from '../core/errors.ts';
import { ensureSafeDir, readJsonFileOrNull, writeJsonAtomic } from './fs-atomic.ts';

/** Canonical slug for each sibling Sovereign Suite web UI app. */
export type SiblingAppSlug =
  | 'tax-prep'
  | 'payroll'
  | 'fixed-assets'
  | 'time-billing'
  | 'eforms'
  | 'tax-research'
  | 'workpapers';

/** Static catalog metadata for a sibling Sovereign Suite local web UI. */
export interface SiblingAppDescriptor {
  readonly slug: SiblingAppSlug;
  readonly packageName: string;
  readonly name: string;
  readonly cliBin: string;
  readonly defaultPort: number;
  readonly description: string;
}

/** Persisted loopback endpoint configuration for a sibling UI. */
export interface SiblingEndpointRecord {
  readonly slug: SiblingAppSlug;
  readonly baseUrl: string;
  readonly updatedAt: string;
}

/** Persisted state file stored at <dataDir>/sibling-endpoints.json. */
export interface SiblingEndpointStoreState {
  readonly schemaVersion: '1.0.0';
  readonly updatedAt: string;
  readonly endpoints: readonly SiblingEndpointRecord[];
}

/** Result of probing a sibling loopback UI endpoint. */
export interface SiblingProbeResult {
  readonly reachable: boolean;
  readonly statusCode: number | null;
  readonly latencyMs: number;
  readonly error: string | null;
}

/** Combined descriptor, configured URL, and hub proxy path for a sibling app. */
export interface SiblingHubEntry {
  readonly descriptor: SiblingAppDescriptor;
  readonly configuredUrl: string | null;
  readonly proxyPath: string;
  readonly launchCommand: string;
  readonly probe?: SiblingProbeResult;
}

const ENDPOINTS_FILE = 'sibling-endpoints.json';
const MIN_PORT = 1;
const MAX_PORT = 65535;
const DEFAULT_PROBE_TIMEOUT_MS = 1500;
const MIN_PROBE_TIMEOUT_MS = 100;
const MAX_PROBE_TIMEOUT_MS = 10_000;
const ALLOWED_LOOPBACK_HOSTS: ReadonlySet<string> = new Set(['127.0.0.1', 'localhost']);

/** Canonical catalog of all 7 sibling Sovereign Suite web UIs. */
export const SIBLING_UI_CATALOG: readonly SiblingAppDescriptor[] = [
  {
    slug: 'tax-prep',
    packageName: 'sovereign-tax-prep',
    name: 'Tax Prep',
    cliBin: 'stax',
    defaultPort: 3101,
    description: '1040 / 1120-S / 1065 / 1120 Glass-Box calculation worksheets, review tickmarks & delivery packages.',
  },
  {
    slug: 'payroll',
    packageName: 'sovereign-payroll',
    name: 'Payroll',
    cliBin: 'spay',
    defaultPort: 3102,
    description: 'Local payroll engine, withholding tables, W-2/941/940 packets & GL batch handoff.',
  },
  {
    slug: 'fixed-assets',
    packageName: 'sovereign-fixed-assets',
    name: 'Fixed Assets',
    cliBin: 'sfa',
    defaultPort: 3103,
    description: 'MACRS/book depreciation schedules, Section 179, bonus depreciation & Form 4562.',
  },
  {
    slug: 'time-billing',
    packageName: 'sovereign-time-billing',
    name: 'Time & Billing',
    cliBin: 'stb',
    defaultPort: 3104,
    description: 'Practice engagements, WIP tracking, retainers/IOLTA trust ledgers & client invoicing.',
  },
  {
    slug: 'eforms',
    packageName: 'sovereign-eforms',
    name: 'eForms (1099 / W-2)',
    cliBin: 'sef',
    defaultPort: 3105,
    description: '1099-NEC, 1099-MISC, 1099-INT/DIV/K and W-2 payer filing preflight & packets.',
  },
  {
    slug: 'tax-research',
    packageName: 'sovereign-tax-research',
    name: 'Tax Research',
    cliBin: 'str',
    defaultPort: 3106,
    description: 'Offline IRC/Regs/Rev. Rul. authority search and SHA-256 verified research memos.',
  },
  {
    slug: 'workpapers',
    packageName: 'sovereign-workpapers',
    name: 'Workpapers & Drop',
    cliBin: 'swp',
    defaultPort: 3107,
    description: 'Tamper-evident workpaper binders, tick-and-tie trails & encrypted client drop.',
  },
];

const CATALOG_MAP: ReadonlyMap<string, SiblingAppDescriptor> = new Map(
  SIBLING_UI_CATALOG.map((item) => [item.slug, item]),
);

/** Type guard checking whether a string is a valid sibling app slug. */
export function isSiblingAppSlug(value: string): value is SiblingAppSlug {
  return typeof value === 'string' && value.length > 0 && CATALOG_MAP.has(value);
}

/** Looks up a sibling app descriptor by slug using a prototype-safe ReadonlyMap. */
export function getSiblingAppDescriptor(slug: string): SiblingAppDescriptor | undefined {
  const key = slug.trim().toLowerCase();
  return key.length === 0 ? undefined : CATALOG_MAP.get(key);
}

function parsePortStrict(rawPort: string): number {
  if (!/^\d{1,5}$/.test(rawPort)) {
    fail('INVALID_INPUT', 'Loopback endpoint URL must include an explicit numeric port (1-65535)');
  }
  const port = Number.parseInt(rawPort, 10);
  if (!Number.isSafeInteger(port) || port < MIN_PORT || port > MAX_PORT) {
    fail('INVALID_INPUT', `Loopback endpoint port out of range: ${rawPort}`);
  }
  return port;
}

function parseUrlOrFail(trimmed: string): URL {
  try {
    return new URL(trimmed);
  } catch {
    fail('INVALID_INPUT', 'Invalid sibling endpoint URL');
  }
}

/**
 * Validates and normalizes a sibling loopback endpoint URL.
 * Rejects non-HTTP schemes, non-loopback hosts, embedded credentials, paths, queries, and fragments.
 */
function assertOriginOnly(parsed: URL): void {
  if (parsed.protocol !== 'http:') fail('NOT_ALLOWED', 'Sibling endpoint URL must use http:// on loopback');
  if (parsed.username !== '' || parsed.password !== '') fail('NOT_ALLOWED', 'Sibling endpoint URL must not include credentials');
  if (parsed.pathname !== '/' && parsed.pathname !== '') fail('INVALID_INPUT', 'Sibling endpoint URL must be an origin without a path');
  if (parsed.search !== '' || parsed.hash !== '') fail('INVALID_INPUT', 'Sibling endpoint URL must not contain query parameters or fragments');
}

/** Validates and normalizes a strictly loopback sibling endpoint URL (127.0.0.1 or localhost only). */
export function validateLoopbackEndpointUrl(rawUrl: string): string {
  const parsed = parseUrlOrFail(rawUrl.trim());
  assertOriginOnly(parsed);
  const host = parsed.hostname.toLowerCase();
  if (!ALLOWED_LOOPBACK_HOSTS.has(host)) {
    fail('NOT_ALLOWED', `Refusing non-loopback sibling host "${host}"; only 127.0.0.1 or localhost is permitted`);
  }
  return `http://${host}:${String(parsePortStrict(parsed.port))}`;
}

function parseEndpointRecord(item: unknown): SiblingEndpointRecord | null {
  if (typeof item !== 'object' || item === null) return null;
  const rec = item as Record<string, unknown>;
  const slug = rec['slug'];
  const baseUrl = rec['baseUrl'];
  if (typeof slug !== 'string' || !isSiblingAppSlug(slug) || typeof baseUrl !== 'string') return null;
  try {
    const normalized = validateLoopbackEndpointUrl(baseUrl);
    const updatedAt = typeof rec['updatedAt'] === 'string' ? rec['updatedAt'] : new Date(0).toISOString();
    return { slug, baseUrl: normalized, updatedAt };
  } catch {
    // intentional-fallback: skip corrupted or non-loopback entries on load (fail-closed SSRF guard).
    return null;
  }
}

function parseStoredEndpoints(raw: unknown): Map<SiblingAppSlug, SiblingEndpointRecord> {
  const map = new Map<SiblingAppSlug, SiblingEndpointRecord>();
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return map;
  const list = (raw as Record<string, unknown>)['endpoints'];
  if (!Array.isArray(list)) return map;
  for (const item of list) {
    const parsed = parseEndpointRecord(item);
    if (parsed !== null) map.set(parsed.slug, parsed);
  }
  return map;
}

/** Loads all valid persisted sibling loopback endpoint records from disk. */
export function loadSiblingEndpoints(dataDir: string): ReadonlyMap<SiblingAppSlug, SiblingEndpointRecord> {
  const safeDir = ensureSafeDir(dataDir);
  const raw = readJsonFileOrNull(join(safeDir, ENDPOINTS_FILE));
  return parseStoredEndpoints(raw);
}

function persistEndpointsMap(
  dataDir: string,
  map: ReadonlyMap<SiblingAppSlug, SiblingEndpointRecord>,
): SiblingEndpointStoreState {
  const safeDir = ensureSafeDir(dataDir);
  const state: SiblingEndpointStoreState = {
    schemaVersion: '1.0.0',
    updatedAt: new Date().toISOString(),
    endpoints: [...map.values()],
  };
  writeJsonAtomic(join(safeDir, ENDPOINTS_FILE), state);
  return state;
}

/** Registers or updates a sibling UI loopback endpoint URL atomically on disk. */
export function saveSiblingEndpoint(
  dataDir: string,
  slug: SiblingAppSlug,
  rawUrl: string,
): SiblingEndpointStoreState {
  if (!isSiblingAppSlug(slug)) fail('INVALID_INPUT', `Unknown sibling app slug: ${String(slug)}`);
  const normalized = validateLoopbackEndpointUrl(rawUrl);
  const current = new Map(loadSiblingEndpoints(dataDir));
  current.set(slug, { slug, baseUrl: normalized, updatedAt: new Date().toISOString() });
  return persistEndpointsMap(dataDir, current);
}

/** Removes a configured sibling UI loopback endpoint atomically from disk. */
export function removeSiblingEndpoint(dataDir: string, slug: SiblingAppSlug): SiblingEndpointStoreState {
  if (!isSiblingAppSlug(slug)) fail('INVALID_INPUT', `Unknown sibling app slug: ${String(slug)}`);
  const current = new Map(loadSiblingEndpoints(dataDir));
  current.delete(slug);
  return persistEndpointsMap(dataDir, current);
}

function clampProbeTimeout(timeoutMs: number): number {
  if (!Number.isFinite(timeoutMs)) return DEFAULT_PROBE_TIMEOUT_MS;
  if (timeoutMs < MIN_PROBE_TIMEOUT_MS || timeoutMs > MAX_PROBE_TIMEOUT_MS) return DEFAULT_PROBE_TIMEOUT_MS;
  return Math.trunc(timeoutMs);
}

function runHttpProbe(target: URL, timeoutMs: number, startMs: number): Promise<SiblingProbeResult> {
  return new Promise<SiblingProbeResult>((resolve) => {
    let settled = false;
    const finish = (result: SiblingProbeResult): void => {
      if (settled) return;
      settled = true;
      resolve(result);
    };
    const req = httpRequest(
      { hostname: target.hostname, port: Number.parseInt(target.port, 10), path: '/', method: 'GET', timeout: timeoutMs },
      (res) => {
        res.resume();
        finish({ reachable: true, statusCode: res.statusCode ?? null, latencyMs: Date.now() - startMs, error: null });
      },
    );
    req.on('timeout', () => {
      req.destroy();
      finish({ reachable: false, statusCode: null, latencyMs: Date.now() - startMs, error: 'Probe timed out' });
    });
    req.on('error', (err: Error) => {
      finish({ reachable: false, statusCode: null, latencyMs: Date.now() - startMs, error: err.message });
    });
    req.end();
  });
}

/** Probes a validated loopback sibling endpoint with a strict bounded timeout. */
export function probeSiblingEndpoint(
  rawUrl: string,
  timeoutMs: number = DEFAULT_PROBE_TIMEOUT_MS,
): Promise<SiblingProbeResult> {
  const startMs = Date.now();
  try {
    const target = new URL(validateLoopbackEndpointUrl(rawUrl));
    return runHttpProbe(target, clampProbeTimeout(timeoutMs), startMs);
  } catch (err) {
    return Promise.resolve({
      reachable: false,
      statusCode: null,
      latencyMs: 0,
      error: err instanceof Error ? err.message : 'Invalid endpoint URL',
    });
  }
}

async function attachProbe(entry: SiblingHubEntry, timeoutMs: number | undefined): Promise<SiblingHubEntry> {
  if (entry.configuredUrl === null) {
    return { ...entry, probe: { reachable: false, statusCode: null, latencyMs: 0, error: 'Not configured' } };
  }
  return { ...entry, probe: await probeSiblingEndpoint(entry.configuredUrl, timeoutMs) };
}

/** Lists all 7 sibling Sovereign Suite apps with configured endpoints and optional live probes. */
export async function listSiblingHubEntries(
  dataDir: string,
  options: { readonly probe?: boolean; readonly timeoutMs?: number } = {},
): Promise<readonly SiblingHubEntry[]> {
  const stored = loadSiblingEndpoints(dataDir);
  const baseEntries = SIBLING_UI_CATALOG.map((descriptor): SiblingHubEntry => ({
    descriptor,
    configuredUrl: stored.get(descriptor.slug)?.baseUrl ?? null,
    proxyPath: `/hub/${descriptor.slug}/`,
    launchCommand: `${descriptor.cliBin} ui --port ${String(descriptor.defaultPort)}`,
  }));
  if (options.probe !== true) return baseEntries;
  return Promise.all(baseEntries.map((entry) => attachProbe(entry, options.timeoutMs)));
}
