/**
 * Atomic JSON store for flexible firm client numbering & external software aliases.
 */
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { assertWithinDir, readRegularFileSync, writeAtomicFile } from '../backup/fs-safe.ts';
import { fail } from '../core/errors.ts';
import {
  CLIENT_GRAPH_VERSION,
  type ClientEntityKind,
  type ClientGraphState,
  type ClientRecord,
  type ExternalAliasSystem,
  type ExternalClientAlias,
  type RegisterClientInput,
} from './types.ts';

const VALID_ENTITY_KINDS = new Set<string>([
  'individual', 'corporation', 's_corp', 'partnership', 'llc', 'trust', 'nonprofit',
]);
const VALID_ALIAS_SYSTEMS = new Set<string>(['prosystem', 'ultratax', 'drake', 'quickbooks', 'other']);
const CLIENT_NUMBER_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,31}$/;

/** Normalizes a client number for case-insensitive uniqueness and lookup. */
export function normalizeClientNumber(raw: string): string {
  return raw.trim().toUpperCase();
}

function graphPaths(dataDir: string): { clientsDir: string; graphPath: string } {
  const clientsDir = join(resolve(dataDir), 'clients');
  return { clientsDir, graphPath: join(clientsDir, 'client-graph.json') };
}

/** Loads the client graph state from <dataDir>/clients/client-graph.json. */
export function loadClientGraph(dataDir: string): ClientGraphState {
  const { clientsDir, graphPath } = graphPaths(dataDir);
  if (!existsSync(graphPath)) {
    return { schemaVersion: CLIENT_GRAPH_VERSION, updatedAt: '', clients: [], links: [] };
  }
  const safePath = assertWithinDir(clientsDir, graphPath);
  const parsed = JSON.parse(readRegularFileSync(safePath).toString('utf8')) as ClientGraphState;
  if ((parsed as { schemaVersion?: unknown }).schemaVersion !== CLIENT_GRAPH_VERSION) {
    fail('SCHEMA', `unexpected client-graph schemaVersion: "${String((parsed as { schemaVersion?: unknown }).schemaVersion)}"`);
  }
  return parsed;
}

/** Persists the client graph state atomically. */
export function saveClientGraph(dataDir: string, state: ClientGraphState): void {
  const { clientsDir, graphPath } = graphPaths(dataDir);
  mkdirSync(clientsDir, { recursive: true });
  writeAtomicFile(graphPath, `${JSON.stringify(state, null, 2)}\n`);
}

function validateClientNumber(raw: string): string {
  const trimmed = raw.trim();
  if (!CLIENT_NUMBER_RE.test(trimmed)) {
    fail('INVALID_INPUT', `invalid clientNumber "${raw}" (use 1-32 alphanumeric/dot/dash/underscore chars)`);
  }
  return trimmed;
}

function validateEntityKind(kind: ClientEntityKind): ClientEntityKind {
  if (!VALID_ENTITY_KINDS.has(kind)) fail('INVALID_INPUT', `invalid entityKind: "${kind}"`);
  return kind;
}

function validateOneAlias(a: ExternalClientAlias): ExternalClientAlias {
  if (!VALID_ALIAS_SYSTEMS.has(a.system)) fail('INVALID_INPUT', `invalid alias system: "${a.system}"`);
  const extId = a.externalId.trim();
  if (extId.length === 0) fail('INVALID_INPUT', 'externalId must be non-empty');
  return a.label ? { system: a.system, externalId: extId, label: a.label.trim() } : { system: a.system, externalId: extId };
}

function validateAliases(aliases?: readonly ExternalClientAlias[]): readonly ExternalClientAlias[] {
  if (!aliases || aliases.length === 0) return [];
  return aliases.map(validateOneAlias);
}

function assertUniqueClientNumber(clients: readonly ClientRecord[], clientNumber: string, ignoreUuid?: string): void {
  const norm = normalizeClientNumber(clientNumber);
  const clash = clients.find((c) => c.uuid !== ignoreUuid && normalizeClientNumber(c.clientNumber) === norm);
  if (clash) {
    fail('DUPLICATE', `clientNumber "${clientNumber}" conflicts with existing client "${clash.clientNumber}" (${clash.uuid})`);
  }
}

/** Registers a new person or business entity with an immutable internal UUID. */
export function registerClient(dataDir: string, input: RegisterClientInput): ClientRecord {
  const clientNumber = validateClientNumber(input.clientNumber);
  const displayName = input.displayName.trim();
  if (displayName.length === 0) fail('INVALID_INPUT', 'displayName must be non-empty');
  const entityKind = validateEntityKind(input.entityKind);
  const externalAliases = validateAliases(input.externalAliases);
  const state = loadClientGraph(dataDir);
  assertUniqueClientNumber(state.clients, clientNumber);

  const now = input.now ?? new Date().toISOString();
  const record: ClientRecord = {
    uuid: randomUUID(),
    clientNumber,
    displayName,
    entityKind,
    externalAliases,
    createdAt: now,
    updatedAt: now,
  };
  saveClientGraph(dataDir, { ...state, updatedAt: now, clients: [...state.clients, record] });
  return record;
}

/** Updates a client's visible firm Client Number while preserving its immutable UUID. */
export function updateClientNumber(
  dataDir: string,
  uuid: string,
  newClientNumber: string,
  now?: string,
): ClientRecord {
  const cleanNum = validateClientNumber(newClientNumber);
  const state = loadClientGraph(dataDir);
  const existing = state.clients.find((c) => c.uuid === uuid);
  if (!existing) fail('NOT_FOUND', `client UUID not found: "${uuid}"`);
  assertUniqueClientNumber(state.clients, cleanNum, uuid);

  const ts = now ?? new Date().toISOString();
  const updated: ClientRecord = { ...existing, clientNumber: cleanNum, updatedAt: ts };
  const clients = state.clients.map((c) => (c.uuid === uuid ? updated : c));
  saveClientGraph(dataDir, { ...state, updatedAt: ts, clients });
  return updated;
}

/** Adds an external software ID alias (ProSystem, UltraTax, Drake, QuickBooks, other). */
export function addExternalAlias(
  dataDir: string,
  uuid: string,
  alias: ExternalClientAlias,
  now?: string,
): ClientRecord {
  const clean = validateAliases([alias])[0];
  if (!clean) fail('INVALID_INPUT', 'alias is required');
  const state = loadClientGraph(dataDir);
  const existing = state.clients.find((c) => c.uuid === uuid);
  if (!existing) fail('NOT_FOUND', `client UUID not found: "${uuid}"`);
  const dup = existing.externalAliases.some(
    (a) => a.system === clean.system && a.externalId.toUpperCase() === clean.externalId.toUpperCase(),
  );
  if (dup) fail('DUPLICATE', `alias ${clean.system}:${clean.externalId} already attached`);

  const ts = now ?? new Date().toISOString();
  const updated: ClientRecord = {
    ...existing,
    externalAliases: [...existing.externalAliases, clean],
    updatedAt: ts,
  };
  const clients = state.clients.map((c) => (c.uuid === uuid ? updated : c));
  saveClientGraph(dataDir, { ...state, updatedAt: ts, clients });
  return updated;
}

/** Lists all registered clients sorted by firm Client Number. */
export function listClients(dataDir: string): readonly ClientRecord[] {
  return [...loadClientGraph(dataDir).clients].sort((a, b) => a.clientNumber.localeCompare(b.clientNumber));
}

/** Finds a client by flexible firm Client Number (case-insensitive). */
export function findClientByNumber(dataDir: string, clientNumber: string): ClientRecord | null {
  const norm = normalizeClientNumber(clientNumber);
  return loadClientGraph(dataDir).clients.find((c) => normalizeClientNumber(c.clientNumber) === norm) ?? null;
}

/** Finds a client by external software system and external ID. */
export function findClientByAlias(
  dataDir: string,
  system: ExternalAliasSystem,
  externalId: string,
): ClientRecord | null {
  const norm = externalId.trim().toUpperCase();
  return (
    loadClientGraph(dataDir).clients.find((c) =>
      c.externalAliases.some((a) => a.system === system && a.externalId.toUpperCase() === norm),
    ) ?? null
  );
}
