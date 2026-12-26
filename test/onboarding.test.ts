import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { registerClient } from '../src/client-graph/index.ts';
import {
  ONBOARDING_STATE_SCHEMA,
  acknowledgeSection7216,
  evaluateArchiveAiAccess,
  getBusinessPreset,
  initOnboarding,
  isValidBusinessPreset,
  listBusinessPresets,
  loadOnboardingState,
  mapLegacyArchiveInOnboarding,
  onboardingStatePath,
  recordClient7216Consent,
  revokeClient7216Consent,
  scanAndMapLegacyArchive,
  type OnboardingState,
} from '../src/onboarding/index.ts';

describe('Guided Onboarding, Legacy Archive Mapping & Fail-Closed IRC §7216 Gate', () => {
  it('supports all 4 business presets and persists plain JSON at <dataDir>/onboarding.json', () => {
    const dir = mkdtempSync(join(tmpdir(), 'sa-onb-'));
    try {
      const presets = listBusinessPresets();
      assert.equal(presets.length, 4);
      assert.equal(isValidBusinessPreset('construction_job_costing'), true);
      assert.equal(isValidBusinessPreset('unknown'), false);
      assert.equal(getBusinessPreset('construction_job_costing').entityLabel, 'Job / Project');
      assert.throws(() => getBusinessPreset('bogus'));

      const state = initOnboarding(dir, {
        presetId: 'cpa_firm',
        backupDir: join(dir, 'nightly-backups'),
        signingKeySkipped: true,
        acknowledge7216: true,
        acknowledgedBy: 'Tyler CPA',
      });
      assert.equal(state.schema, ONBOARDING_STATE_SCHEMA);
      assert.equal(state.presetId, 'cpa_firm');
      assert.equal(state.section7216Acknowledged, true);
      assert.deepEqual(state.completedSteps, [1, 2, 3, 5]);

      const reloaded = loadOnboardingState(dir);
      assert.equal(reloaded.section7216AcknowledgedBy, 'Tyler CPA');

      // Corrupted onboarding.json fails closed
      writeFileSync(onboardingStatePath(dir), '{"schema":"bad"}');
      assert.throws(() => loadOnboardingState(dir));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('maps legacy client archive folders read-only, flags ambiguity, and rejects symlinks (FM-008/FM-031)', () => {
    const dir = mkdtempSync(join(tmpdir(), 'sa-arch-'));
    const archiveDir = join(dir, 'legacy-archive');
    const outsideDir = join(dir, 'outside-secret');
    try {
      mkdirSync(archiveDir, { recursive: true });
      mkdirSync(outsideDir, { recursive: true });

      registerClient(dir, { clientNumber: '1234', displayName: 'Smith Family', entityKind: 'individual' });
      registerClient(dir, { clientNumber: '5678', displayName: 'Bayou Builders LLC', entityKind: 'llc' });

      mkdirSync(join(archiveDir, '1234 - Smith Tax'));
      mkdirSync(join(archiveDir, '1234 5678 Combined'));
      mkdirSync(join(archiveDir, '9999 - Mystery Folder'));
      symlinkSync(outsideDir, join(archiveDir, '1234-symlink-escape'));

      const state = mapLegacyArchiveInOnboarding(dir, archiveDir);
      const mapping = state.archiveMapping;
      assert.ok(mapping !== undefined);
      assert.equal(mapping.readOnly, true);
      assert.equal(mapping.matchedFolders.length, 1);
      assert.equal(mapping.ambiguousFolders.length, 1);
      assert.equal(mapping.unmatchedFolders.length, 1);
      assert.deepEqual(mapping.skippedSymlinks, ['1234-symlink-escape']);

      // Symlinked archiveRootDir itself is rejected fail-closed
      const symRoot = join(dir, 'symlink-root');
      symlinkSync(archiveDir, symRoot);
      assert.throws(() => scanAndMapLegacyArchive(dir, symRoot));

      // Control character in path rejected
      assert.throws(() => scanAndMapLegacyArchive(dir, '/tmp/bad\u0000path'));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('enforces fail-closed IRC §7216 Cloud-AI Archive Gate including OpenRouter, expiration, revocation & malformed timestamps', () => {
    const dir = mkdtempSync(join(tmpdir(), 'sa-7216-'));
    try {
      let state = initOnboarding(dir, { presetId: 'cpa_firm' });

      // 1. Local/Ollama always allowed even before §7216 ack or consent
      const localOk = evaluateArchiveAiAccess(state, { clientUuid: 'c-1', provider: 'ollama' });
      assert.equal(localOk.allowed, true);
      assert.equal(localOk.isLocalProvider, true);
      assert.equal(localOk.reasonCode, 'LOCAL_OFFLINE_ALLOWED');

      // 2. Cloud BYOK blocked before firm §7216 ack
      const noAck = evaluateArchiveAiAccess(state, { clientUuid: 'c-1', provider: 'openai' });
      assert.equal(noAck.allowed, false);
      assert.equal(noAck.reasonCode, 'FIRM_7216_NOT_ACKNOWLEDGED');

      // 3. After firm ack, still blocked without per-client consent
      state = acknowledgeSection7216(dir, 'Managing Partner');
      const noConsent = evaluateArchiveAiAccess(state, { clientUuid: 'c-1', provider: 'openai' });
      assert.equal(noConsent.allowed, false);
      assert.equal(noConsent.reasonCode, 'NO_CLIENT_7216_CONSENT');

      // 4. Unknown non-local provider also blocked fail-closed
      const unknownCloud = evaluateArchiveAiAccess(state, { clientUuid: 'c-1', provider: 'custom-cloud-llm' });
      assert.equal(unknownCloud.allowed, false);
      assert.equal(unknownCloud.reasonCode, 'NO_CLIENT_7216_CONSENT');

      // 5. OpenRouter missing or wildcard downstreamProvider blocked fail-closed
      assert.equal(
        evaluateArchiveAiAccess(state, { clientUuid: 'c-1', provider: 'openrouter' }).reasonCode,
        'OPENROUTER_DOWNSTREAM_REQUIRED',
      );
      assert.equal(
        evaluateArchiveAiAccess(state, { clientUuid: 'c-1', provider: 'openrouter', downstreamProvider: '*' }).reasonCode,
        'OPENROUTER_DOWNSTREAM_REQUIRED',
      );
      assert.throws(() => recordClient7216Consent(dir, {
        clientUuid: 'c-1',
        provider: 'openrouter',
        downstreamProvider: 'any',
        grantedBy: 'owner',
      }));

      // 6. Grant exact OpenRouter + downstream consent -> allowed for exact downstream, blocked for different downstream
      state = recordClient7216Consent(dir, {
        clientUuid: 'c-1',
        provider: 'openrouter',
        downstreamProvider: 'anthropic',
        grantedBy: 'owner',
        grantedAt: '2026-01-01T00:00:00.000Z',
        expiresAt: '2026-12-31T23:59:59.000Z',
      });
      assert.equal(
        evaluateArchiveAiAccess(state, {
          clientUuid: 'c-1',
          provider: 'openrouter',
          downstreamProvider: 'anthropic',
          nowIso: '2026-06-01T00:00:00.000Z',
        }).allowed,
        true,
      );
      assert.equal(
        evaluateArchiveAiAccess(state, {
          clientUuid: 'c-1',
          provider: 'openrouter',
          downstreamProvider: 'openai',
          nowIso: '2026-06-01T00:00:00.000Z',
        }).allowed,
        false,
      );

      // 7. Expired consent blocked
      const expired = evaluateArchiveAiAccess(state, {
        clientUuid: 'c-1',
        provider: 'openrouter',
        downstreamProvider: 'anthropic',
        nowIso: '2027-01-02T00:00:00.000Z',
      });
      assert.equal(expired.allowed, false);
      assert.equal(expired.reasonCode, 'CONSENT_EXPIRED');

      // 8. Revoked consent blocked
      state = revokeClient7216Consent(dir, {
        clientUuid: 'c-1',
        provider: 'openrouter',
        downstreamProvider: 'anthropic',
        revokedAt: '2026-03-01T00:00:00.000Z',
      });
      const revoked = evaluateArchiveAiAccess(state, {
        clientUuid: 'c-1',
        provider: 'openrouter',
        downstreamProvider: 'anthropic',
        nowIso: '2026-06-01T00:00:00.000Z',
      });
      assert.equal(revoked.allowed, false);
      assert.equal(revoked.reasonCode, 'CONSENT_REVOKED');

      // 9. Malformed consent timestamps fail closed
      const malformedState: OnboardingState = {
        ...state,
        consents: [{ clientUuid: 'c-2', provider: 'openai', grantedBy: 'owner', grantedAt: '2026-01-01T00:00:00.000Z', expiresAt: 'not-a-date' }],
      };
      const malformed = evaluateArchiveAiAccess(malformedState, { clientUuid: 'c-2', provider: 'openai' });
      assert.equal(malformed.allowed, false);
      assert.equal(malformed.reasonCode, 'CONSENT_MALFORMED');

      // 10. Invalid provider/clientUuid/timestamp fail closed
      assert.equal(evaluateArchiveAiAccess(state, { clientUuid: 'c-1', provider: '' }).reasonCode, 'INVALID_PROVIDER');
      assert.equal(evaluateArchiveAiAccess(state, { clientUuid: '', provider: 'openai' }).reasonCode, 'INVALID_CLIENT_UUID');
      assert.equal(evaluateArchiveAiAccess(state, { clientUuid: 'c-1', provider: 'openai', nowIso: 'bad' }).reasonCode, 'INVALID_TIMESTAMP');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
  it('validates all onboarding & consent guard error branches', () => {
    const dir = mkdtempSync(join(tmpdir(), 'sa-onb-err-'));
    try {
      assert.throws(() => initOnboarding(dir, { presetId: 'bogus' as unknown as 'cpa_firm' }));
      assert.throws(() => initOnboarding(dir, { presetId: 'cpa_firm', backupDir: '/tmp/bad\u0000dir' }));
      assert.throws(() => acknowledgeSection7216(dir, '   '));
      assert.throws(() => recordClient7216Consent(dir, { clientUuid: '', provider: 'openai', grantedBy: 'owner' }));
      assert.throws(() => recordClient7216Consent(dir, { clientUuid: 'c-1', provider: 'openai', grantedBy: 'owner', grantedAt: 'bad-date' }));
      assert.throws(() => recordClient7216Consent(dir, { clientUuid: 'c-1', provider: 'openai', grantedBy: 'owner', expiresAt: 'bad-date' }));
      assert.throws(() => revokeClient7216Consent(dir, { clientUuid: 'c-1', provider: 'openai', revokedAt: 'bad-date' }));
      assert.throws(() => revokeClient7216Consent(dir, { clientUuid: 'c-none', provider: 'openai' }));

      const state = acknowledgeSection7216(dir, 'Owner');
      const badGranted: OnboardingState = {
        ...state,
        consents: [{ clientUuid: 'c-x', provider: 'openai', grantedBy: 'owner', grantedAt: 'bad-date' }],
      };
      assert.equal(evaluateArchiveAiAccess(badGranted, { clientUuid: 'c-x', provider: 'openai' }).reasonCode, 'CONSENT_MALFORMED');

      const badRevoked: OnboardingState = {
        ...state,
        consents: [{ clientUuid: 'c-x', provider: 'openai', grantedBy: 'owner', grantedAt: '2026-01-01T00:00:00.000Z', revokedAt: 'bad-date' }],
      };
      assert.equal(evaluateArchiveAiAccess(badRevoked, { clientUuid: 'c-x', provider: 'openai' }).reasonCode, 'CONSENT_REVOKED');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
