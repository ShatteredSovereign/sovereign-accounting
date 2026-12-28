/**
 * PII-redacted packet and exception serializer for BYOK model context.
 * Strips tax ids, bank numbers, emails, secrets and out-of-ACL client records.
 */
import type { Json } from './canonical.ts';

const SSN_RE = /\b[0-9]{3}-[0-9]{2}-[0-9]{4}\b/g;
const EIN_RE = /\b[0-9]{2}-[0-9]{7}\b/g;
const BANK_RE = /\b[0-9]{8,17}\b/g;
const EMAIL_RE = /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi;
const SECRET_KEY_RE = /(passphrase|password|secret|token|api[_-]?key|private[_-]?key|authorization)/i;
const PII_KEY_RE = /(ssn|itin|ein|tax[_-]?id|bank|account[_-]?number|routing|iban|email|phone|address|client[_-]?name)/i;
const FORBIDDEN_KEYS: ReadonlySet<string> = new Set(['__proto__', 'constructor', 'prototype']);

/** ACL scope used when serializing packets for a model. */
export interface PacketRedactScope {
  readonly allowedClientIds?: readonly string[];
  readonly allowedEngagementIds?: readonly string[];
}

function redactText(value: string): string {
  return value
    .replace(SSN_RE, '[redacted-ssn]')
    .replace(EIN_RE, '[redacted-ein]')
    .replace(EMAIL_RE, '[redacted-email]')
    .replace(BANK_RE, '[redacted-number]');
}

function clientAllowed(clientId: string | null, scope: PacketRedactScope): boolean {
  if (scope.allowedClientIds === undefined) return true;
  if (clientId === null) return true;
  return scope.allowedClientIds.includes(clientId);
}

function engagementAllowed(engagementId: string | null, scope: PacketRedactScope): boolean {
  if (scope.allowedEngagementIds === undefined) return true;
  if (engagementId === null) return true;
  return scope.allowedEngagementIds.includes(engagementId);
}

function redactValue(key: string, value: Json, scope: PacketRedactScope): Json | undefined {
  if (SECRET_KEY_RE.test(key) || PII_KEY_RE.test(key)) return '[redacted]';
  if (typeof value === 'string') return redactText(value);
  if (Array.isArray(value)) return value.map((item, i) => redactValue(String(i), item, scope) ?? null);
  if (value !== null && typeof value === 'object') return redactObject(value, scope);
  return value;
}

function recordClientId(obj: { [key: string]: Json }): string | null {
  const raw = obj.client_id ?? obj.clientId;
  return typeof raw === 'string' ? raw : null;
}

function recordEngagementId(obj: { [key: string]: Json }): string | null {
  const raw = obj.engagement_id ?? obj.engagementId;
  return typeof raw === 'string' ? raw : null;
}

function writeOwn(out: { [key: string]: Json }, key: string, value: Json): void {
  Object.defineProperty(out, key, { value, enumerable: true, writable: true, configurable: true });
}

function redactObject(obj: { [key: string]: Json }, scope: PacketRedactScope): Json {
  if (!clientAllowed(recordClientId(obj), scope) || !engagementAllowed(recordEngagementId(obj), scope)) {
    return { redacted: true, reason: 'out-of-acl' };
  }
  const out: { [key: string]: Json } = Object.create(null) as { [key: string]: Json };
  for (const [key, value] of Object.entries(obj)) {
    if (FORBIDDEN_KEYS.has(key)) continue;
    const next = redactValue(key, value, scope);
    if (next !== undefined) writeOwn(out, key, next);
  }
  return { ...out };
}

/**
 * Serialize a packet, exception report or AJE payload with PII and secrets stripped.
 * Records whose client or engagement is outside `scope` are replaced, never leaked.
 */
export function serializeRedactedPacket(value: Json, scope: PacketRedactScope = {}): Json {
  if (value === null || typeof value !== 'object') {
    return typeof value === 'string' ? redactText(value) : value;
  }
  if (Array.isArray(value)) return value.map((item) => serializeRedactedPacket(item, scope));
  return redactObject(value, scope);
}
