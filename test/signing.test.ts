import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  SIGNING_KEYFILE_SCHEMA,
  SIGNING_LEDGER_SCHEMA,
  SIGNING_RECORD_SCHEMA,
  VALID_MILESTONE_TYPES,
  appendSignOffRecord,
  createEmptySignOffLedger,
  decryptPreparerPrivateKey,
  generatePreparerKeyfile,
  loadPreparerKeyfile,
  loadSignOffLedger,
  maskPtinLast4,
  registerPreparerKey,
  revokePreparerKey,
  rotateLedgerPreparerKey,
  rotatePreparerKey,
  savePreparerKeyfile,
  saveSignOffLedger,
  serializeSignOffRecordsJsonl,
  verifyMilestoneSignOff,
  verifySignOffChain,
  type MilestoneType,
  type PreparerKeyfile,
  type SignOffLedger,
} from '../src/signing/index.ts';

function sha256(s: string): string {
  return createHash('sha256').update(s, 'utf8').digest('hex');
}

describe('Portable Ed25519 Preparer Sign-Off Engine (sovereign-accounting core)', () => {
  it('generates portable encrypted keyfile with zero plaintext private key and supports all 7 milestones', () => {
    const dir = mkdtempSync(join(tmpdir(), 'sa-sign-'));
    try {
      const gen = generatePreparerKeyfile({
        preparerId: 'cpa-tyler',
        preparerName: 'Tyler Tolbert, CPA',
        passphrase: 'correct-horse-battery-staple',
        ptinOrLast4: 'P01234567',
      });
      assert.equal(gen.keyfile.schema, SIGNING_KEYFILE_SCHEMA);
      assert.equal(gen.keyfile.ptinLast4, '4567');
      assert.equal(maskPtinLast4('P99887766'), '7766');

      const keyPath = join(dir, 'cpa-tyler.key.json');
      savePreparerKeyfile(keyPath, gen.keyfile);
      const rawDisk = readFileSync(keyPath, 'utf8');
      assert.equal(rawDisk.includes('BEGIN PRIVATE KEY'), false);
      const loadedKey = loadPreparerKeyfile(keyPath);
      assert.equal(loadedKey.keyId, gen.keyfile.keyId);

      let ledger = registerPreparerKey(createEmptySignOffLedger(), loadedKey);
      const milestones: MilestoneType[] = [
        'bank_reconciliation',
        'journal_batch_approval',
        'period_close',
        'financial_statement_approval',
        'payroll_release',
        'return_signoff',
        'efile_release',
      ];
      assert.equal(VALID_MILESTONE_TYPES.size, 7);

      for (const m of milestones) {
        const res = appendSignOffRecord(ledger, {
          keyfile: loadedKey,
          passphrase: 'correct-horse-battery-staple',
          milestoneType: m,
          targetSha256: sha256(`target-${m}`),
          clientUuid: 'client-uuid-001',
          period: '2026-Q4',
          note: `Approved ${m}`,
        });
        assert.equal(res.record.schema, SIGNING_RECORD_SCHEMA);
        ledger = res.ledger;
      }

      const ledgerPath = join(dir, 'signoff-ledger.json');
      saveSignOffLedger(ledgerPath, ledger);
      const reloaded = loadSignOffLedger(ledgerPath);
      assert.equal(reloaded.schema, SIGNING_LEDGER_SCHEMA);

      const chain = verifySignOffChain(reloaded);
      assert.equal(chain.valid, true);
      assert.equal(chain.recordCount, 7);
      assert.equal(chain.keyCount, 1);

      const mv = verifyMilestoneSignOff(reloaded, {
        milestoneType: 'period_close',
        targetSha256: sha256('target-period_close'),
      });
      assert.equal(mv.verified, true);
      assert.equal(mv.matchingRecord?.milestoneType, 'period_close');

      const jsonl = serializeSignOffRecordsJsonl(reloaded);
      assert.equal(jsonl.trim().split('\n').length, 7);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('supports verified rotation and emergency dead-PC rotation while preserving pre-revocation verification', () => {
    const k1 = generatePreparerKeyfile({
      preparerId: 'cpa-jane',
      preparerName: 'Jane Doe',
      passphrase: 'passphrase-one-strong',
      createdAt: '2026-01-01T00:00:00.000Z',
    });
    let ledger = registerPreparerKey(createEmptySignOffLedger(), k1.keyfile, '2026-01-01T00:00:00.000Z');
    ledger = appendSignOffRecord(ledger, {
      keyfile: k1.keyfile,
      passphrase: 'passphrase-one-strong',
      milestoneType: 'bank_reconciliation',
      targetSha256: sha256('jan-recon'),
      signedAt: '2026-01-15T12:00:00.000Z',
    }).ledger;

    // Emergency dead-PC rotation (no previous keyfile needed)
    const k2 = rotatePreparerKey({
      previousKeyId: k1.keyfile.keyId,
      preparerId: 'cpa-jane',
      preparerName: 'Jane Doe',
      newPassphrase: 'passphrase-two-strong',
      createdAt: '2026-02-01T00:00:00.000Z',
    });
    ledger = rotateLedgerPreparerKey(ledger, {
      newKey: k2.keyfile,
      revokedAt: '2026-02-01T00:00:00.000Z',
      reason: 'Workstation motherboard died',
    });

    // Old key cannot sign after revocation
    assert.throws(() => {
      appendSignOffRecord(ledger, {
        keyfile: k1.keyfile,
        passphrase: 'passphrase-one-strong',
        milestoneType: 'period_close',
        targetSha256: sha256('feb-close'),
        signedAt: '2026-02-02T00:00:00.000Z',
      });
    });

    // New key signs cleanly and entire chain (including pre-revocation k1 record) verifies!
    ledger = appendSignOffRecord(ledger, {
      keyfile: k2.keyfile,
      passphrase: 'passphrase-two-strong',
      milestoneType: 'period_close',
      targetSha256: sha256('feb-close'),
      signedAt: '2026-02-02T00:00:00.000Z',
    }).ledger;

    const verified = verifySignOffChain(ledger);
    assert.equal(verified.valid, true);
    assert.equal(verified.recordCount, 2);
    assert.equal(verified.keyCount, 2);
  });

  it('adversarial: rejects wrong passphrase, short GCM IV/tag, malformed revokedAt, bidi chars, prototype pollution, and symlinks', () => {
    const dir = mkdtempSync(join(tmpdir(), 'sa-sign-adv-'));
    try {
      const k = generatePreparerKeyfile({
        preparerId: 'cpa-adv',
        preparerName: 'Adv Tester',
        passphrase: 'super-secure-passphrase',
      });

      // Wrong passphrase
      assert.throws(() => decryptPreparerPrivateKey(k.keyfile, 'wrong-passphrase-123'));

      // Short GCM IV (< 12 bytes) and short auth tag (< 16 bytes)
      const shortIv: PreparerKeyfile = {
        ...k.keyfile,
        cipher: { ...k.keyfile.cipher, ivBase64: Buffer.alloc(8).toString('base64') },
      };
      assert.throws(() => decryptPreparerPrivateKey(shortIv, 'super-secure-passphrase'));

      const shortTag: PreparerKeyfile = {
        ...k.keyfile,
        cipher: { ...k.keyfile.cipher, authTagBase64: Buffer.alloc(8).toString('base64') },
      };
      assert.throws(() => decryptPreparerPrivateKey(shortTag, 'super-secure-passphrase'));

      // Bidi / invisible Unicode rejected (FM-012)
      assert.throws(() => generatePreparerKeyfile({
        preparerId: 'cpa-bidi',
        preparerName: 'Jane\u202eDoe',
        passphrase: 'super-secure-passphrase',
      }));

      // Malformed revokedAt fails closed during chain verification
      let ledger = registerPreparerKey(createEmptySignOffLedger(), k.keyfile);
      ledger = appendSignOffRecord(ledger, {
        keyfile: k.keyfile,
        passphrase: 'super-secure-passphrase',
        milestoneType: 'payroll_release',
        targetSha256: sha256('payroll-1'),
      }).ledger;
      const malformedRevokedLedger: SignOffLedger = {
        ...ledger,
        keys: ledger.keys.map((entry) => ({ ...entry, revokedAt: 'not-a-valid-date' })),
      };
      const malformedCheck = verifySignOffChain(malformedRevokedLedger);
      assert.equal(malformedCheck.valid, false);
      assert.ok(malformedCheck.issues.some((i) => i.code === 'INVALID_TIMESTAMP'));

      // Tampered record hash detected
      const tampered: SignOffLedger = {
        ...ledger,
        records: ledger.records.map((r) => ({ ...r, note: 'tampered-note' })),
      };
      assert.equal(verifySignOffChain(tampered).valid, false);

      // Prototype pollution key in ledger JSON rejected (FM-014)
      const pollutedPath = join(dir, 'polluted.json');
      writeFileSync(pollutedPath, '{"schema":"sovereign.signoff-ledger.v1","keys":[],"records":[],"__proto__":{"polluted":true}}');
      assert.throws(() => loadSignOffLedger(pollutedPath));

      // Symlinked keyfile rejected (FM-031)
      const realKey = join(dir, 'real.key.json');
      const symKey = join(dir, 'link.key.json');
      savePreparerKeyfile(realKey, k.keyfile);
      symlinkSync(realKey, symKey);
      assert.throws(() => loadPreparerKeyfile(symKey));

      // Revoke unknown key throws
      assert.throws(() => revokePreparerKey(ledger, { keyId: 'nonexistent', reason: 'test' }));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
  it('detects every SignOffIssueCode in verifySignOffChain and rejects invalid ledger persistence', () => {
    const dir = mkdtempSync(join(tmpdir(), 'sa-sign-cov-'));
    try {
      const k1 = generatePreparerKeyfile({
        preparerId: 'cpa-one',
        preparerName: 'One CPA',
        passphrase: 'passphrase-alpha-123',
        createdAt: '2026-01-01T00:00:00.000Z',
      });
      const k2 = generatePreparerKeyfile({
        preparerId: 'cpa-two',
        preparerName: 'Two CPA',
        passphrase: 'passphrase-beta-123',
        createdAt: '2026-01-01T00:00:00.000Z',
      });
      let ledger = registerPreparerKey(createEmptySignOffLedger(), k1.keyfile, '2026-01-01T00:00:00.000Z');
      const rec = appendSignOffRecord(ledger, {
        keyfile: k1.keyfile,
        passphrase: 'passphrase-alpha-123',
        milestoneType: 'bank_reconciliation',
        targetSha256: sha256('doc-1'),
        signedAt: '2026-01-10T00:00:00.000Z',
      });
      ledger = rec.ledger;

      // Invalid ledger schema
      const badSchema = verifySignOffChain({ ...ledger, schema: 'bad' as unknown as typeof SIGNING_LEDGER_SCHEMA });
      assert.equal(badSchema.valid, false);
      assert.ok(badSchema.issues.some((i) => i.code === 'INVALID_SCHEMA'));

      // Duplicate keyId + keyId mismatch
      const dupKey = verifySignOffChain({ ...ledger, keys: [...ledger.keys, ledger.keys[0]!, { ...k2.keyfile, registeredAt: '2026-01-01T00:00:00.000Z', keyId: 'wrong-id' }] });
      assert.equal(dupKey.valid, false);
      assert.ok(dupKey.issues.some((i) => i.code === 'DUPLICATE_KEY_ID'));
      assert.ok(dupKey.issues.some((i) => i.code === 'KEY_ID_MISMATCH'));

      // Broken prevHash, invalid milestone, invalid targetSha256, invalid signedAt, bad signature
      const badRecord = verifySignOffChain({
        ...ledger,
        records: [{
          ...rec.record,
          prevHash: 'f'.repeat(64),
          milestoneType: 'bogus' as MilestoneType,
          targetSha256: 'not-a-hash',
          signedAt: 'not-a-date',
          signatureBase64: Buffer.alloc(64).toString('base64'),
        }],
      });
      assert.equal(badRecord.valid, false);
      assert.ok(badRecord.issues.some((i) => i.code === 'BROKEN_HASH_LINK'));
      assert.ok(badRecord.issues.some((i) => i.code === 'INVALID_MILESTONE'));
      assert.ok(badRecord.issues.some((i) => i.code === 'INVALID_TARGET_HASH'));
      assert.ok(badRecord.issues.some((i) => i.code === 'INVALID_TIMESTAMP'));
      assert.ok(badRecord.issues.some((i) => i.code === 'INVALID_SIGNATURE'));

      // Unknown key
      const unknownKey = verifySignOffChain({ ...ledger, keys: [] });
      assert.ok(unknownKey.issues.some((i) => i.code === 'UNKNOWN_KEY'));

      // Public key & preparer mismatch
      const mismatchedKey = verifySignOffChain({
        ...ledger,
        keys: [{ ...ledger.keys[0]!, publicKeyPem: k2.keyfile.publicKeyPem, preparerId: 'other-id' }],
      });
      assert.ok(mismatchedKey.issues.some((i) => i.code === 'PUBLIC_KEY_MISMATCH'));
      assert.ok(mismatchedKey.issues.some((i) => i.code === 'PREPARER_MISMATCH'));

      // Key revoked before signoff
      const revokedBefore = verifySignOffChain({
        ...ledger,
        keys: [{ ...ledger.keys[0]!, revokedAt: '2026-01-05T00:00:00.000Z' }],
      });
      assert.ok(revokedBefore.issues.some((i) => i.code === 'KEY_REVOKED_BEFORE_SIGNOFF'));

      // verifyMilestoneSignOff: missing target & invalid chain
      const missing = verifyMilestoneSignOff(ledger, { milestoneType: 'efile_release', targetSha256: sha256('nope') });
      assert.equal(missing.verified, false);
      assert.equal(missing.chainValid, true);
      const invalidChainMv = verifyMilestoneSignOff(badSchema.valid ? ledger : { ...ledger, keys: [] }, {
        milestoneType: 'bank_reconciliation',
        targetSha256: sha256('doc-1'),
      });
      assert.equal(invalidChainMv.verified, false);
      assert.equal(invalidChainMv.chainValid, false);

      // Store error branches: non-object JSON, invalid schema on load & save
      const badJsonPath = join(dir, 'array.json');
      writeFileSync(badJsonPath, '[]');
      assert.throws(() => loadSignOffLedger(badJsonPath));
      const badSchemaPath = join(dir, 'bad-schema.json');
      writeFileSync(badSchemaPath, '{"schema":"wrong","keys":[],"records":[]}');
      assert.throws(() => loadSignOffLedger(badSchemaPath));
      assert.throws(() => saveSignOffLedger(join(dir, 'out.json'), { ...ledger, schema: 'wrong' as unknown as typeof SIGNING_LEDGER_SCHEMA }));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
  it('covers verified key rotation, malformed keyfile structures, and ledger guard branches', () => {
    const k1 = generatePreparerKeyfile({
      preparerId: 'cpa-ver',
      preparerName: 'Verified CPA',
      passphrase: 'passphrase-ver-1111',
      createdAt: '2026-01-01T00:00:00.000Z',
    });
    // Verified rotation with previousKeyfile + previousPassphrase
    const k2 = rotatePreparerKey({
      previousKeyId: k1.keyfile.keyId,
      preparerId: 'cpa-ver',
      preparerName: 'Verified CPA',
      newPassphrase: 'passphrase-ver-2222',
      previousKeyfile: k1.keyfile,
      previousPassphrase: 'passphrase-ver-1111',
      createdAt: '2026-02-01T00:00:00.000Z',
    });
    assert.equal(k2.keyfile.rotatedFromKeyId, k1.keyfile.keyId);

    // Mismatched previousKeyId throws
    assert.throws(() => rotatePreparerKey({
      previousKeyId: 'wrong-key-id',
      preparerId: 'cpa-ver',
      preparerName: 'Verified CPA',
      newPassphrase: 'passphrase-ver-3333',
      previousKeyfile: k1.keyfile,
      previousPassphrase: 'passphrase-ver-1111',
    }));

    // Invalid PTIN & short passphrase
    assert.throws(() => maskPtinLast4('12'));
    assert.throws(() => generatePreparerKeyfile({ preparerId: 'x', preparerName: 'X', passphrase: 'short' }));

    // Malformed keyfile structures rejected by decrypt
    assert.throws(() => decryptPreparerPrivateKey({ ...k1.keyfile, schema: 'bad' as unknown as typeof SIGNING_KEYFILE_SCHEMA }, 'passphrase-ver-1111'));
    assert.throws(() => decryptPreparerPrivateKey({ ...k1.keyfile, algorithm: 'rsa' as unknown as 'ed25519' }, 'passphrase-ver-1111'));
    assert.throws(() => decryptPreparerPrivateKey({ ...k1.keyfile, keyId: 'tampered' }, 'passphrase-ver-1111'));

    // Ledger duplicate registration, autoRegisterKey, invalid timestamp, invalid targetSha256, invalid milestone
    const ledger = registerPreparerKey(createEmptySignOffLedger(), k1.keyfile, '2026-01-01T00:00:00.000Z');
    assert.equal(registerPreparerKey(ledger, k1.keyfile, '2026-01-01T00:00:00.000Z').keys.length, 1);
    assert.throws(() => registerPreparerKey(createEmptySignOffLedger(), k1.keyfile, 'not-a-date'));
    assert.throws(() => rotateLedgerPreparerKey(ledger, { newKey: k1.keyfile }));
    assert.throws(() => appendSignOffRecord(ledger, {
      keyfile: k1.keyfile,
      passphrase: 'passphrase-ver-1111',
      milestoneType: 'bogus' as MilestoneType,
      targetSha256: sha256('x'),
    }));
    assert.throws(() => appendSignOffRecord(ledger, {
      keyfile: k1.keyfile,
      passphrase: 'passphrase-ver-1111',
      milestoneType: 'period_close',
      targetSha256: 'not-a-sha256',
    }));
    const auto = appendSignOffRecord(createEmptySignOffLedger(), {
      keyfile: k1.keyfile,
      passphrase: 'passphrase-ver-1111',
      milestoneType: 'period_close',
      targetSha256: sha256('auto-reg'),
      autoRegisterKey: true,
    });
    assert.equal(auto.ledger.keys.length, 1);
  });
  it('rejects empty preparer fields, missing keyfile, oversized JSON, and excessive JSON nesting', () => {
    const dir = mkdtempSync(join(tmpdir(), 'sa-sign-edge-'));
    try {
      assert.throws(() => generatePreparerKeyfile({ preparerId: '   ', preparerName: 'Name', passphrase: 'strong-passphrase-123' }));
      assert.throws(() => generatePreparerKeyfile({ preparerId: 'id', preparerName: '   ', passphrase: 'strong-passphrase-123' }));
      assert.throws(() => loadPreparerKeyfile(join(dir, 'missing.key.json')));

      // Deeply nested JSON (>32 levels) rejected
      let deep = '{"a":1}';
      for (let i = 0; i < 40; i += 1) deep = `{"n":${deep}}`;
      const deepPath = join(dir, 'deep.json');
      writeFileSync(deepPath, deep);
      assert.throws(() => loadPreparerKeyfile(deepPath));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
  it('validates keyfile KDF bounds, empty passphrase decrypt, invalid signature PEM, and ledger revocation branches', () => {
    const k = generatePreparerKeyfile({
      preparerId: 'cpa-kdf',
      preparerName: 'KDF Tester',
      passphrase: 'passphrase-kdf-1234',
      createdAt: '2026-01-01T00:00:00.000Z',
    });
    assert.throws(() => decryptPreparerPrivateKey(k.keyfile, ''));
    assert.throws(() => decryptPreparerPrivateKey({
      ...k.keyfile,
      kdf: { ...k.keyfile.kdf, N: 100 },
    }, 'passphrase-kdf-1234'));
    assert.throws(() => decryptPreparerPrivateKey({
      ...k.keyfile,
      cipher: { ...k.keyfile.cipher, name: 'aes-128-cbc' as unknown as 'aes-256-gcm' },
    }, 'passphrase-kdf-1234'));
    assert.throws(() => rotatePreparerKey({
      previousKeyId: k.keyfile.keyId,
      preparerId: 'cpa-kdf',
      preparerName: 'KDF Tester',
      newPassphrase: 'passphrase-kdf-5678',
      previousKeyfile: k.keyfile,
    }));

    const ledger = registerPreparerKey(createEmptySignOffLedger(), k.keyfile, '2026-01-01T00:00:00.000Z');
    assert.throws(() => revokePreparerKey(ledger, { keyId: k.keyfile.keyId, reason: '   ' }));
    assert.throws(() => revokePreparerKey(ledger, { keyId: k.keyfile.keyId, reason: 'bad date', revokedAt: 'invalid' }));
    assert.throws(() => appendSignOffRecord(createEmptySignOffLedger(), {
      keyfile: k.keyfile,
      passphrase: 'passphrase-kdf-1234',
      milestoneType: 'period_close',
      targetSha256: sha256('unregistered'),
    }));
  });
});
