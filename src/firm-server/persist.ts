/**
 * Atomic JSON persistence for the local Firm Server state file.
 * Personal and Solo Business default to zero-login; Firm Server mode stores seats and sessions.
 */
import { join } from 'node:path';
import { ensureSafeDir, readJsonFileOrNull, writeJsonAtomic } from '../modules/fs-atomic.ts';
import type { FirmSeat, FirmServerState, PublicFirmSeat, WorkspaceMode } from './types.ts';

function statePath(dataDir: string): string {
  return join(ensureSafeDir(dataDir), '.sovereign', 'firm-server.json');
}

function defaultState(mode: WorkspaceMode = 'solo-business'): FirmServerState {
  return {
    schemaVersion: '1.0.0',
    mode,
    authRequired: false,
    firmName: '',
    upgradedAt: null,
    seats: [],
    sessions: [],
    workItems: [],
  };
}

/** Loads the current Firm Server state (defaults to zero-login Solo Business). */
export function loadFirmServerState(dataDir: string, defaultMode: WorkspaceMode = 'solo-business'): FirmServerState {
  const persisted = readJsonFileOrNull(statePath(dataDir)) as FirmServerState | null;
  return persisted ?? defaultState(defaultMode);
}

/** Writes the Firm Server state atomically to `.sovereign/firm-server.json`. */
export function saveFirmServerState(dataDir: string, state: FirmServerState): void {
  writeJsonAtomic(statePath(dataDir), state);
}

/** Strips password hash, salt, TOTP secret, and recovery hashes from a FirmSeat for API/UI display. */
export function toPublicSeat(seat: FirmSeat): PublicFirmSeat {
  return {
    seatId: seat.seatId,
    username: seat.username,
    displayName: seat.displayName,
    role: seat.role,
    allowedClientIds: seat.allowedClientIds,
    allowedModules: seat.allowedModules,
    active: seat.active,
    createdAt: seat.createdAt,
    totpEnabled: seat.totpEnabled === true,
  };
}
