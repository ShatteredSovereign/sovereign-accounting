import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import {
  readClientAccessAudit,
  setClientAclPolicy,
  verifyClientAccessAuditChain,
} from '../src/acl/index.ts';
import type { FirmSeat } from '../src/firm-server/types.ts';
import {
  addMissingDocument,
  assertIsoDate,
  assertValidTaxYear,
  computeStatutoryDates,
  generateEsignKeyPair,
  getPermittedEsignEnvelope,
  listPermittedDeadlines,
  listPermittedEsignEnvelopes,
  loadEsignStore,
  loadPracticeDeadlines,
  markMissingDocumentReceived,
  normalizeStateCode,
  signEsignPacket,
  updateDeadlineStatus,
  upsertClientDeadline,
  verifyEsignEnvelope,
  type EsignEnvelope,
} from '../src/practice/index.ts';
import { searchCommandPalette } from '../src/workspace/palette.ts';

function makeSeat(overrides: Partial<FirmSeat> = {}): FirmSeat {
  return {
    seatId: 'seat_partner',
    username: 'partner',
    displayName: 'Managing Partner',
    role: 'partner',
    passwordSalt: '',
    passwordHash: '',
    allowedClientIds: '*',
    allowedModules: '*',
    active: true,
    createdAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

describe('Busy-Season Deadlines, Extensions & Missing Docs Queue', () => {
  it('computes federal statutory due dates and weekend roll-forwards deterministically', () => {
    // TY 2025 -> filed in 2026: 2026-03-15 is Sunday -> rolls to Monday 2026-03-16; 2026-04-15 is Wednesday
    const sCorp = computeStatutoryDates(2025, 'form_1120s');
    assert.equal(sCorp.extensionForm, 'form_7004');
    assert.equal(sCorp.federalDueDate, '2026-03-16');
    assert.equal(sCorp.extendedDueDate, '2026-09-15');

    const indiv = computeStatutoryDates(2025, 'form_1040');
    assert.equal(indiv.extensionForm, 'form_4868');
    assert.equal(indiv.federalDueDate, '2026-04-15');
    assert.equal(indiv.extendedDueDate, '2026-10-15');

    // TY 2022 -> filed in 2023: 2023-04-15 is Saturday -> rolls to Monday 2023-04-17; 2023-10-15 is Sunday -> 2023-10-16
    const cCorp = computeStatutoryDates(2022, 'form_1120');
    assert.equal(cCorp.extensionForm, 'form_7004');
    assert.equal(cCorp.federalDueDate, '2023-04-17');
    assert.equal(cCorp.extendedDueDate, '2023-10-16');

    const part = computeStatutoryDates(2025, 'form_1065');
    assert.equal(part.extensionForm, 'form_7004');
    assert.equal(part.federalDueDate, '2026-03-16');

    assert.throws(() => assertValidTaxYear(Number.NaN), /taxYear/);
    assert.throws(() => assertValidTaxYear(1999), /taxYear/);
    assert.throws(() => assertIsoDate('2026-02-30', 'due'), /calendar date/);
    assert.throws(() => assertIsoDate('not-a-date', 'due'), /YYYY-MM-DD/);
    assert.equal(normalizeStateCode('la'), 'LA');
    assert.equal(normalizeStateCode(''), '');
    assert.throws(() => normalizeStateCode('LOUISIANA'), /2-letter/);
  });

  it('tracks deadlines, extensions, missing docs queue, formula neutralization, ACLs & hash-chained audit', () => {
    const dir = mkdtempSync(join(tmpdir(), 'sa-practice-dl-'));
    try {
      const partner = makeSeat();
      const staff = makeSeat({ seatId: 'seat_staff', username: 'staff', role: 'preparer', allowedClientIds: ['bayou-llc'] });

      setClientAclPolicy(dir, { clientId: 'vip-trust', tier: 'partner_only', assignedSeatIds: [], actorSeatId: 'seat_partner' });

      const created = upsertClientDeadline({
        dataDir: dir,
        seat: partner,
        clientId: 'bayou-llc',
        clientName: 'Bayou Craft LLC',
        taxYear: 2025,
        entityType: 'form_1120s',
        stateCode: 'LA',
        stateDueDate: '2026-05-15',
        nowIso: '2026-02-01T12:00:00.000Z',
      });
      assert.equal(created.deadline.status, 'not-started');
      assert.equal(created.deadline.extensionForm, 'form_7004');
      assert.equal(created.deadline.stateCode, 'LA');

      // Re-upsert preserves existing status & updates state due date
      const updated = upsertClientDeadline({
        dataDir: dir,
        seat: partner,
        clientId: 'bayou-llc',
        taxYear: 2025,
        entityType: 'form_1120s',
        stateCode: 'LA',
        stateDueDate: '2026-05-18',
      });
      assert.equal(updated.deadline.stateDueDate, '2026-05-18');
      assert.equal(updated.deadline.clientName, 'Bayou Craft LLC');

      // Marking extended without date + confirmation ref fails closed
      assert.throws(() => updateDeadlineStatus({
        dataDir: dir,
        seat: partner,
        deadlineId: created.deadline.deadlineId,
        status: 'extended',
      }), /confirmation reference/);

      const ext = updateDeadlineStatus({
        dataDir: dir,
        seat: partner,
        deadlineId: created.deadline.deadlineId,
        status: 'extended',
        extensionFiledDate: '2026-03-10',
        extensionConfirmationRef: 'IRS-7004-99881',
      });
      assert.equal(ext.deadline.status, 'extended');
      assert.equal(ext.deadline.extensionConfirmationRef, 'IRS-7004-99881');

      // Missing Documents Queue + formula neutralization
      const withDoc = addMissingDocument({
        dataDir: dir,
        seat: partner,
        deadlineId: created.deadline.deadlineId,
        item: '=SUM(A1:A2) K-1 Schedule',
        notes: '+1-555-0100 client follow-up',
      });
      assert.equal(withDoc.deadline.missingDocs.length, 1);
      const doc = withDoc.deadline.missingDocs[0];
      assert.ok(doc);
      assert.ok(doc.item.startsWith("'="));
      assert.ok(doc.notes.startsWith("'+"));
      assert.equal(doc.received, false);

      const received = markMissingDocumentReceived({
        dataDir: dir,
        seat: partner,
        deadlineId: created.deadline.deadlineId,
        docId: doc.docId,
        received: true,
        notes: 'Uploaded via portal',
      });
      assert.equal(received.deadline.missingDocs[0]?.received, true);
      assert.ok(received.deadline.missingDocs[0]?.receivedDate);

      const reopened = markMissingDocumentReceived({
        dataDir: dir,
        seat: partner,
        deadlineId: created.deadline.deadlineId,
        docId: doc.docId,
        received: false,
      });
      assert.equal(reopened.deadline.missingDocs[0]?.received, false);
      assert.equal(reopened.deadline.missingDocs[0]?.receivedDate, null);

      assert.throws(() => markMissingDocumentReceived({
        dataDir: dir,
        seat: partner,
        deadlineId: created.deadline.deadlineId,
        docId: 'mdoc_missing',
        received: true,
      }), /not found/);

      // Partner adds vip-trust; staff cannot see or mutate vip-trust
      upsertClientDeadline({
        dataDir: dir,
        seat: partner,
        clientId: 'vip-trust',
        taxYear: 2025,
        entityType: 'form_1040',
      });
      assert.equal(listPermittedDeadlines(dir, partner).length, 2);
      assert.equal(listPermittedDeadlines(dir, partner, { taxYear: 2025, status: 'extended' }).length, 1);
      assert.equal(listPermittedDeadlines(dir, staff).length, 1);
      assert.throws(() => upsertClientDeadline({
        dataDir: dir,
        seat: staff,
        clientId: 'vip-trust',
        taxYear: 2025,
        entityType: 'form_1040',
      }), /Access denied/);

      // Verify hash-chained audit trail & workstation attribution
      const audit = readClientAccessAudit(dir);
      assert.ok(audit.some((e) => e.action === 'denied' && e.clientId === 'vip-trust'));
      assert.ok(audit.every((e) => e.workstation.length > 0));
      assert.equal(verifyClientAccessAuditChain(dir).valid, true);

      // Additional branch coverage: filter mismatches, filedDate, clearing extension ref, invalid inputs
      assert.equal(listPermittedDeadlines(dir, partner, { taxYear: 2020 }).length, 0);
      assert.equal(listPermittedDeadlines(dir, partner, { status: 'filed' }).length, 0);
      const filed = updateDeadlineStatus({
        dataDir: dir,
        seat: partner,
        deadlineId: created.deadline.deadlineId,
        status: 'filed',
        filedDate: '2026-04-12',
        extensionConfirmationRef: '',
        extensionFiledDate: '',
      });
      assert.equal(filed.deadline.filedDate, '2026-04-12');
      assert.equal(filed.deadline.extensionFiledDate, null);
      assert.equal(filed.deadline.extensionConfirmationRef, null);
      assert.throws(() => updateDeadlineStatus({ dataDir: dir, seat: partner, deadlineId: 'dl_nope', status: 'in-prep' }), /not found/);
      assert.throws(() => addMissingDocument({ dataDir: dir, seat: partner, deadlineId: created.deadline.deadlineId, item: '' }), /required/);
      assert.throws(() => addMissingDocument({ dataDir: dir, seat: partner, deadlineId: created.deadline.deadlineId, item: 'x'.repeat(250) }), /exceeds/);

      // Corrupt store fails closed
      writeFileSync(join(dir, 'practice-deadlines.json'), '{"bad":true}', 'utf8');
      assert.throws(() => loadPracticeDeadlines(dir), /Corrupt/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('Portable Ed25519 Client E-Signature (Form 8879 & Engagement Letters)', () => {
  it('signs, verifies, detects tampering, and enforces consent + ACLs', () => {
    const dir = mkdtempSync(join(tmpdir(), 'sa-practice-esign-'));
    try {
      const partner = makeSeat();
      const staff = makeSeat({ seatId: 'seat_staff', username: 'staff', role: 'preparer', allowedClientIds: ['acme'] });
      setClientAclPolicy(dir, { clientId: 'vip-client', tier: 'partner_only', assignedSeatIds: [], actorSeatId: 'seat_partner' });

      // Missing consent fails closed
      assert.throws(() => signEsignPacket({
        dataDir: dir,
        seat: partner,
        clientId: 'vip-client',
        taxYear: 2025,
        documentKind: 'form_8879',
        documentTitle: 'TY 2025 Form 8879',
        documentBody: 'I authorize ERO electronic filing.',
        signerName: 'Jane Doe',
        signerRole: 'taxpayer',
        consentChecked: false,
      }), /consent/);

      // Staff denied on partner_only client
      assert.throws(() => signEsignPacket({
        dataDir: dir,
        seat: staff,
        clientId: 'vip-client',
        taxYear: 2025,
        documentKind: 'engagement_letter',
        documentTitle: '2025 Engagement Letter',
        documentBody: 'Scope of services.',
        signerName: 'Jane Doe',
        signerRole: 'partner',
        consentChecked: true,
      }), /Access denied/);

      // Sign with explicit portable keypair
      const keyPair = generateEsignKeyPair();
      const signed = signEsignPacket({
        dataDir: dir,
        seat: partner,
        clientId: 'vip-client',
        taxYear: 2025,
        documentKind: 'form_8879',
        documentTitle: 'TY 2025 IRS Form 8879',
        documentBody: 'AGI: $142,500. Total Tax: $24,100. ERO PIN authorized.',
        signerName: 'Jane Doe',
        signerRole: 'taxpayer',
        consentChecked: true,
        signerIp: '127.0.0.1',
        keyPair,
      });
      assert.equal(signed.envelope.keyId, keyPair.keyId);
      assert.equal(verifyEsignEnvelope(signed.envelope).ok, true);

      // ACL-gated read
      assert.equal(listPermittedEsignEnvelopes(dir, partner).length, 1);
      assert.equal(listPermittedEsignEnvelopes(dir, staff).length, 0);
      assert.equal(getPermittedEsignEnvelope(dir, partner, signed.envelope.envelopeId).envelopeId, signed.envelope.envelopeId);
      assert.throws(() => getPermittedEsignEnvelope(dir, staff, signed.envelope.envelopeId), /Access denied/);
      assert.throws(() => getPermittedEsignEnvelope(dir, partner, 'esig_missing'), /not found/);

      // Tamper detection: modified documentBody
      const tamperedBody: EsignEnvelope = {
        ...signed.envelope,
        packet: { ...signed.envelope.packet, documentBody: 'AGI: $1.00 (tampered)' },
      };
      const vBody = verifyEsignEnvelope(tamperedBody);
      assert.equal(vBody.ok, false);
      assert.ok(vBody.reasons.some((r) => r.includes('SHA-256 mismatch')));

      // Tamper detection: modified signerName in attestation
      const tamperedAttest: EsignEnvelope = {
        ...signed.envelope,
        attestation: { ...signed.envelope.attestation, signerName: 'Mallory' },
      };
      const vAttest = verifyEsignEnvelope(tamperedAttest);
      assert.equal(vAttest.ok, false);
      assert.ok(vAttest.reasons.some((r) => r.includes('Ed25519')));

      // Tamper detection: malformed public key PEM
      const badPem: EsignEnvelope = { ...signed.envelope, publicKeyPem: 'not-a-pem' };
      const vPem = verifyEsignEnvelope(badPem);
      assert.equal(vPem.ok, false);
      assert.ok(vPem.reasons.length >= 2);

      // Audit chain intact
      assert.equal(verifyClientAccessAuditChain(dir).valid, true);

      // Additional branch coverage: empty/oversized body, invalid schema/consent tamper
      assert.throws(() => signEsignPacket({
        dataDir: dir, seat: partner, clientId: 'vip-client', taxYear: 2025,
        documentKind: 'form_8879', documentTitle: 'T', documentBody: '   ',
        signerName: 'Jane', signerRole: 'taxpayer', consentChecked: true,
      }), /documentBody is required/);
      assert.throws(() => signEsignPacket({
        dataDir: dir, seat: partner, clientId: 'vip-client', taxYear: 2025,
        documentKind: 'form_8879', documentTitle: 'T', documentBody: 'x'.repeat(260 * 1024),
        signerName: 'Jane', signerRole: 'taxpayer', consentChecked: true,
      }), /exceeds/);
      const badSchema = { ...signed.envelope, schemaVersion: 'wrong.v0' } as unknown as EsignEnvelope;
      assert.equal(verifyEsignEnvelope(badSchema).ok, false);
      const badConsent = { ...signed.envelope, attestation: { ...signed.envelope.attestation, consentChecked: false } } as unknown as EsignEnvelope;
      assert.equal(verifyEsignEnvelope(badConsent).ok, false);

      // Corrupt esign store fails closed
      writeFileSync(join(dir, 'practice-esign.json'), '{"oops":1}', 'utf8');
      assert.throws(() => loadEsignStore(dir), /Corrupt/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('includes Practice / Deadlines / E-Sign / Client Drop in Ctrl+K Command Palette with ACL filtering', () => {
    const allowed = searchCommandPalette({
      query: '8879',
      clients: [{ clientId: 'c1', name: 'Client One' }],
      accounts: [],
      customReports: [],
      canViewClient: () => true,
    });
    assert.ok(allowed.some((i) => i.id === 'act-practice-esign'));

    const denied = searchCommandPalette({
      query: '8879',
      clients: [{ clientId: 'c1', name: 'Client One' }],
      accounts: [],
      customReports: [],
      canViewClient: () => false,
    });
    assert.equal(denied.some((i) => i.id === 'act-practice-esign'), false);
  });
});
