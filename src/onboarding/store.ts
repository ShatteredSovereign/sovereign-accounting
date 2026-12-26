/**
 * Plain-JSON persistence for guided onboarding and IRC §7216 cloud-AI consents
 * at `<dataDir>/onboarding.json` (atomic temp-file + fsync + rename, zero DPAPI).
 */
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { hasControlChars, readRegularFileSync, writeAtomicFile } from '../backup/fs-safe.ts';
import { fail } from '../core/errors.ts';
import { appendSection7216Consent, markSection7216ConsentRevoked } from './archive-gate.ts';
import { scanAndMapLegacyArchive, type ScanLegacyArchiveOptions } from './archive-map.ts';
import { isValidBusinessPreset } from './presets.ts';
import {
  ONBOARDING_STATE_SCHEMA,
  type GrantSection7216ConsentInput,
  type InitOnboardingInput,
  type OnboardingState,
  type RevokeSection7216ConsentInput,
} from './types.ts';

/** Returns the plain-JSON path `<dataDir>/onboarding.json`. */
export function onboardingStatePath(dataDir: string): string {
  return join(resolve(dataDir), 'onboarding.json');
}

function createDefaultOnboardingState(dataDir: string): OnboardingState {
  return {
    schema: ONBOARDING_STATE_SCHEMA,
    presetId: 'small_business',
    dataDir: resolve(dataDir),
    signingKeySkipped: false,
    section7216Acknowledged: false,
    consents: [],
    completedSteps: [],
    updatedAt: new Date().toISOString(),
  };
}

function computeCompletedSteps(state: OnboardingState): readonly number[] {
  const steps: number[] = [1, 2];
  if (state.signingKeyId !== undefined || state.signingKeySkipped) steps.push(3);
  if (state.archiveMapping !== undefined) steps.push(4);
  if (state.section7216Acknowledged) steps.push(5);
  return steps;
}

/** Loads `<dataDir>/onboarding.json` or returns a fresh default state if not yet initialized. */
export function loadOnboardingState(dataDir: string): OnboardingState {
  const filePath = onboardingStatePath(dataDir);
  if (!existsSync(filePath)) return createDefaultOnboardingState(dataDir);
  const raw = readRegularFileSync(filePath).toString('utf8');
  const parsed = JSON.parse(raw) as Partial<OnboardingState>;
  if (parsed.schema !== ONBOARDING_STATE_SCHEMA || !Array.isArray(parsed.consents)) {
    fail('INVALID_INPUT', 'onboarding.json schema is invalid or corrupted');
  }
  return parsed as OnboardingState;
}

/** Persists `OnboardingState` atomically to `<dataDir>/onboarding.json`. */
export function saveOnboardingState(dataDir: string, state: OnboardingState): OnboardingState {
  const next: OnboardingState = {
    ...state,
    dataDir: resolve(dataDir),
    completedSteps: computeCompletedSteps(state),
  };
  writeAtomicFile(onboardingStatePath(dataDir), `${JSON.stringify(next, null, 2)}\n`);
  return next;
}

function resolveAckFields(
  current: OnboardingState,
  input: InitOnboardingInput,
  nowIso: string,
): Pick<OnboardingState, 'section7216Acknowledged' | 'section7216AcknowledgedBy' | 'section7216AcknowledgedAt'> {
  if (input.acknowledge7216 !== true) {
    return {
      section7216Acknowledged: current.section7216Acknowledged,
      ...(current.section7216AcknowledgedBy === undefined ? {} : { section7216AcknowledgedBy: current.section7216AcknowledgedBy }),
      ...(current.section7216AcknowledgedAt === undefined ? {} : { section7216AcknowledgedAt: current.section7216AcknowledgedAt }),
    };
  }
  return {
    section7216Acknowledged: true,
    section7216AcknowledgedBy: input.acknowledgedBy?.trim() || 'owner',
    section7216AcknowledgedAt: nowIso,
  };
}

function assertValidInitInput(input: InitOnboardingInput): void {
  if (!isValidBusinessPreset(input.presetId)) {
    fail('INVALID_INPUT', `invalid business preset: "${String(input.presetId)}"`);
  }
  if (input.backupDir !== undefined && hasControlChars(input.backupDir)) {
    fail('INVALID_INPUT', 'backupDir must not contain control characters');
  }
}

function resolveOptionalPaths(current: OnboardingState, input: InitOnboardingInput): Pick<OnboardingState, 'backupDir' | 'signingKeyId'> {
  const backupDir = input.backupDir?.trim() ? resolve(input.backupDir.trim()) : current.backupDir;
  const signingKeyId = input.signingKeyId?.trim() || current.signingKeyId;
  return {
    ...(backupDir === undefined ? {} : { backupDir }),
    ...(signingKeyId === undefined ? {} : { signingKeyId }),
  };
}

/** Initializes or updates guided onboarding settings (preset, backup path, signing key, §7216). */
export function initOnboarding(dataDir: string, input: InitOnboardingInput): OnboardingState {
  assertValidInitInput(input);
  const current = loadOnboardingState(dataDir);
  const nowIso = input.nowIso ?? new Date().toISOString();
  const updated: OnboardingState = {
    ...current,
    presetId: input.presetId,
    ...resolveOptionalPaths(current, input),
    signingKeySkipped: input.signingKeySkipped ?? current.signingKeySkipped,
    ...resolveAckFields(current, input, nowIso),
    updatedAt: nowIso,
  };
  return saveOnboardingState(dataDir, updated);
}

/** Records firm-level acknowledgment of the mandatory IRC §7216 cloud-AI disclosure. */
export function acknowledgeSection7216(
  dataDir: string,
  acknowledgedBy: string,
  nowIso: string = new Date().toISOString(),
): OnboardingState {
  const actor = acknowledgedBy.trim();
  if (actor.length === 0) fail('INVALID_INPUT', 'acknowledgedBy is required');
  const current = loadOnboardingState(dataDir);
  return saveOnboardingState(dataDir, {
    ...current,
    section7216Acknowledged: true,
    section7216AcknowledgedBy: actor,
    section7216AcknowledgedAt: nowIso,
    updatedAt: nowIso,
  });
}

/** Maps a read-only legacy archive folder and persists the preview into `onboarding.json`. */
export function mapLegacyArchiveInOnboarding(
  dataDir: string,
  archiveRootDir: string,
  options: ScanLegacyArchiveOptions = {},
): OnboardingState {
  const mapping = scanAndMapLegacyArchive(dataDir, archiveRootDir, options);
  const current = loadOnboardingState(dataDir);
  return saveOnboardingState(dataDir, {
    ...current,
    archiveMapping: mapping,
    updatedAt: mapping.mappedAt,
  });
}

/** Grants and persists a per-client IRC §7216 cloud-AI written consent record. */
export function recordClient7216Consent(
  dataDir: string,
  input: GrantSection7216ConsentInput,
): OnboardingState {
  const current = loadOnboardingState(dataDir);
  const consents = appendSection7216Consent(current.consents, input);
  return saveOnboardingState(dataDir, {
    ...current,
    consents,
    updatedAt: input.grantedAt ?? new Date().toISOString(),
  });
}

/** Revokes and persists a per-client IRC §7216 cloud-AI consent record. */
export function revokeClient7216Consent(
  dataDir: string,
  input: RevokeSection7216ConsentInput,
): OnboardingState {
  const current = loadOnboardingState(dataDir);
  const consents = markSection7216ConsentRevoked(current.consents, input);
  return saveOnboardingState(dataDir, {
    ...current,
    consents,
    updatedAt: input.revokedAt ?? new Date().toISOString(),
  });
}
