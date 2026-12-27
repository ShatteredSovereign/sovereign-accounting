/**
 * Fail-closed URL policy for SimpleFIN claim and account fetch.
 * HTTPS is required. Private, loopback, link-local, CGNAT, and metadata hosts are refused
 * unless a unit-test fixture explicitly allows loopback.
 */
import { lookup } from 'node:dns/promises';
import { fail } from '../../core/errors.ts';
import type { SimpleFinNetworkPolicy } from './types.ts';

const LOOPBACK_HOSTS: ReadonlySet<string> = new Set(['127.0.0.1', '::1', 'localhost']);
const BLOCKED_HOST_NAMES: ReadonlySet<string> = new Set([
  'metadata.google.internal',
  'metadata.google.com',
  'instance-data',
]);

const IPV4_OCTET_COUNT = 4;
const IPV4_OCTET_MAX = 255;
const THIS_NETWORK = 0;
const RFC1918_10 = 10;
const LOOPBACK_127 = 127;
const LINK_LOCAL_A = 169;
const LINK_LOCAL_B = 254;
const RFC1918_172 = 172;
const RFC1918_172_MIN = 16;
const RFC1918_172_MAX = 31;
const RFC1918_192 = 192;
const RFC1918_192_B = 168;
const CGNAT_A = 100;
const CGNAT_MIN = 64;
const CGNAT_MAX = 127;
const BYTE_MASK = 255;
const HIGH_BYTE_SHIFT = 8;

function parseIpv4(host: string): readonly [number, number, number, number] | null {
  const parts = host.split('.');
  if (parts.length !== IPV4_OCTET_COUNT || !parts.every((p) => /^[0-9]{1,3}$/.test(p))) return null;
  const octets = parts.map((p) => Number(p));
  if (octets.some((n) => n > IPV4_OCTET_MAX)) return null;
  return [octets[0] ?? 0, octets[1] ?? 0, octets[2] ?? 0, octets[3] ?? 0];
}

function isRfc1918ClassAOrC(a: number, b: number): boolean {
  if (a === RFC1918_10) return true;
  return a === RFC1918_192 && b === RFC1918_192_B;
}

function isRfc1918ClassB(a: number, b: number): boolean {
  return a === RFC1918_172 && b >= RFC1918_172_MIN && b <= RFC1918_172_MAX;
}

function isCgnat(a: number, b: number): boolean {
  return a === CGNAT_A && b >= CGNAT_MIN && b <= CGNAT_MAX;
}

function isRfc1918OrCgnat(a: number, b: number): boolean {
  if (isRfc1918ClassAOrC(a, b)) return true;
  if (isRfc1918ClassB(a, b)) return true;
  return isCgnat(a, b);
}

/** Default policy. Loopback is enabled only when SA_SIMPLEFIN_TEST_LOOPBACK=1 for local mock servers. */
export function defaultSimpleFinPolicy(env: NodeJS.ProcessEnv): SimpleFinNetworkPolicy {
  return env['SA_SIMPLEFIN_TEST_LOOPBACK'] === '1' ? { allowLoopbackForTests: true } : {};
}

function isPrivateIpv4(host: string): boolean {
  const octets = parseIpv4(host);
  if (octets === null) return false;
  const [a, b] = octets;
  if (a === THIS_NETWORK || a === LOOPBACK_127) return true;
  if (a === LINK_LOCAL_A && b === LINK_LOCAL_B) return true;
  return isRfc1918OrCgnat(a, b);
}

function mappedIpv4FromHex(mapped: string): string | null {
  const parts = mapped.split(':');
  if (parts.length !== 2) return null;
  const hi = Number.parseInt(parts[0] ?? '', 16);
  const lo = Number.parseInt(parts[1] ?? '', 16);
  if (!Number.isInteger(hi) || !Number.isInteger(lo)) return null;
  const o1 = (hi >> HIGH_BYTE_SHIFT) & BYTE_MASK;
  const o2 = hi & BYTE_MASK;
  const o3 = (lo >> HIGH_BYTE_SHIFT) & BYTE_MASK;
  const o4 = lo & BYTE_MASK;
  return `${String(o1)}.${String(o2)}.${String(o3)}.${String(o4)}`;
}

function mappedIpv4(mapped: string): string | null {
  return mapped.includes('.') ? mapped : mappedIpv4FromHex(mapped);
}

function isUniqueLocalOrLinkLocal(lower: string): boolean {
  return lower.startsWith('fc') || lower.startsWith('fd') || lower.startsWith('fe80');
}

function isBlockedMappedIpv6(lower: string): boolean {
  if (!lower.startsWith('::ffff:')) return false;
  const ipv4 = mappedIpv4(lower.slice('::ffff:'.length));
  return ipv4 !== null && (isPrivateIpv4(ipv4) || ipv4 === '127.0.0.1');
}

function isBlockedIpv6(host: string): boolean {
  const lower = host.toLowerCase().replace(/^\[|\]$/g, '');
  if (!lower.includes(':')) return false;
  if (lower === '::' || lower === '::1') return true;
  if (isUniqueLocalOrLinkLocal(lower)) return true;
  return isBlockedMappedIpv6(lower);
}

function hostnameOf(parsed: URL): string {
  return parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
}

function isLoopbackHost(host: string): boolean {
  return LOOPBACK_HOSTS.has(host) || host === '::1';
}

function isBlockedHost(host: string): boolean {
  return isLoopbackHost(host) || isPrivateIpv4(host) || isBlockedIpv6(host);
}

function assertPublicHost(host: string, allowLoopback: boolean): void {
  if (BLOCKED_HOST_NAMES.has(host)) fail('NOT_ALLOWED', 'SimpleFIN URL host is not allowed');
  if (!isBlockedHost(host)) return;
  if (allowLoopback && isLoopbackHost(host)) return;
  fail('NOT_ALLOWED', 'SimpleFIN URL host is private, loopback, or link-local');
}

function parseUrlOrFail(raw: string): URL {
  try {
    return new URL(raw);
  } catch {
    fail('INVALID_INPUT', 'SimpleFIN URL is not a valid absolute URL');
  }
}

function assertProtocol(parsed: URL, allowLoopback: boolean): void {
  if (parsed.protocol === 'https:') return;
  if (allowLoopback && parsed.protocol === 'http:' && isLoopbackHost(hostnameOf(parsed))) return;
  fail('NOT_ALLOWED', 'SimpleFIN URL must use HTTPS');
}

async function lookupHost(host: string): Promise<{ address: string }[]> {
  try {
    return await lookup(host, { all: true });
  } catch {
    fail('INVALID_INPUT', 'SimpleFIN URL host could not be resolved');
  }
}

async function assertResolvedAddresses(host: string, allowLoopback: boolean): Promise<void> {
  if (parseIpv4(host) !== null || host.includes(':')) return;
  const records = await lookupHost(host);
  if (records.length === 0) fail('INVALID_INPUT', 'SimpleFIN URL host could not be resolved');
  for (const rec of records) assertPublicHost(rec.address.toLowerCase(), allowLoopback);
}

function shouldResolveDns(policy: SimpleFinNetworkPolicy): boolean {
  return policy.resolveDns !== false && policy.transport === undefined;
}

/**
 * Validates a SimpleFIN claim or Access URL.
 * Access URLs may embed Basic-Auth userinfo; claim URLs must not.
 */
export async function assertSafeSimpleFinUrl(
  rawUrl: string,
  policy: SimpleFinNetworkPolicy,
  kind: 'claim' | 'access',
): Promise<URL> {
  const parsed = parseUrlOrFail(rawUrl.trim());
  const allowLoopback = policy.allowLoopbackForTests === true;
  assertProtocol(parsed, allowLoopback);
  if (kind === 'claim' && (parsed.username !== '' || parsed.password !== '')) {
    fail('NOT_ALLOWED', 'SimpleFIN claim URL must not embed credentials');
  }
  const host = hostnameOf(parsed);
  if (host === '') fail('INVALID_INPUT', 'SimpleFIN URL is missing a host');
  assertPublicHost(host, allowLoopback);
  if (shouldResolveDns(policy)) await assertResolvedAddresses(host, allowLoopback);
  return parsed;
}
