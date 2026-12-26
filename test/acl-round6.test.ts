import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import {
  appendClientAccessAudit,
  canSeatViewClient,
  computeGrantExpiry,
  createAccessRequest,
  decideAccessRequest,
  detectSnoopingAlerts,
  filterClientsForSeat,
  loadClientAclState,
  readClientAccessAudit,
  revokeAccessGrant,
  setClientAclPolicy,
  verifyClientAccessAuditChain,
} from '../src/acl/index.ts';
import type { FirmSeat } from '../src/firm-server/types.ts';

function seat(overrides: Partial<FirmSeat>): FirmSeat {
  return {
    seatId: 'seat-staff-1',
    username: 'staff1',
    displayName: 'Staff One',
    role: 'preparer',
    passwordSalt: '',
    passwordHash: '',
    allowedClientIds: '*',
    allowedModules: '*',
    active: true,
    createdAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

describe('Round 6: Client-Level ACLs, Inline Requests & Workstation Snooping Audit', () => {
  it('enforces fail-closed standard, assigned_only, and partner_only tiers with scoped grants', () => {
    const dir = mkdtempSync(join(tmpdir(), 'sa-acl-r6-'));
    try {
      setClientAclPolicy(dir, {
        clientId: 'client-vip',
        tier: 'partner_only',
        signingPartnerSeatId: 'seat-partner',
        assignedSeatIds: [],
        actorSeatId: 'seat-partner',
        workstation: 'PARTNER-PC',
      });
      setClientAclPolicy(dir, {
        clientId: 'client-team',
        tier: 'assigned_only',
        signingPartnerSeatId: 'seat-partner',
        assignedSeatIds: ['seat-assigned'],
        actorSeatId: 'seat-partner',
        workstation: 'PARTNER-PC',
      });

      const state = loadClientAclState(dir);
      const partner = seat({ seatId: 'seat-partner', role: 'partner' });
      const assigned = seat({ seatId: 'seat-assigned', role: 'preparer' });
      const snoop = seat({ seatId: 'seat-snoop', role: 'bookkeeper' });
      const inactive = seat({ seatId: 'seat-off', role: 'partner', active: false });
      const scoped = seat({ seatId: 'seat-scoped', role: 'preparer', allowedClientIds: ['client-other'] });

      assert.equal(canSeatViewClient(state, inactive, 'client-std').allowed, false);
      assert.equal(canSeatViewClient(state, partner, 'client-vip').allowed, true);
      assert.equal(canSeatViewClient(state, snoop, 'client-vip').allowed, false);
      assert.equal(canSeatViewClient(state, assigned, 'client-team').allowed, true);
      assert.equal(canSeatViewClient(state, snoop, 'client-team').allowed, false);
      assert.equal(canSeatViewClient(state, snoop, 'client-std').allowed, true);
      assert.equal(canSeatViewClient(state, scoped, 'client-std').allowed, false);

      // filterClientsForSeat returns zero metadata for unauthorized clients
      const visible = filterClientsForSeat(
        state,
        snoop,
        [
          { id: 'client-vip', name: 'VIP' },
          { id: 'client-team', name: 'Team' },
          { id: 'client-std', name: 'Std' },
        ],
        (c) => c.id,
      );
      assert.deepEqual(visible.map((v) => v.id), ['client-std']);

      // 1-click access request -> partner approves (24h) -> snoop gains access -> partner revokes -> denied again
      const reqRes = createAccessRequest(dir, {
        seatId: 'seat-snoop',
        seatName: 'Staff Snoop',
        clientId: 'client-team',
        reason: 'Covering bank rec',
      });
      assert.equal(reqRes.request.status, 'pending');

      // Non-partner cannot approve
      assert.throws(
        () =>
          decideAccessRequest(dir, {
            requestId: reqRes.request.requestId,
            decision: 'approve',
            scope: '24h',
            actorSeatId: 'seat-assigned',
            actorRole: 'preparer',
          }),
        /Only a partner/,
      );

      const approved = decideAccessRequest(dir, {
        requestId: reqRes.request.requestId,
        decision: 'approve',
        scope: '24h',
        actorSeatId: 'seat-partner',
        actorRole: 'partner',
        workstation: 'PARTNER-PC',
      });
      assert.equal(approved.request.status, 'approved');
      assert.ok(approved.grant);

      // Now allowed via active grant
      const nowDecision = canSeatViewClient(approved.state, snoop, 'client-team');
      assert.equal(nowDecision.allowed, true);
      assert.equal(nowDecision.viaGrantId, approved.grant.grantId);

      // Expired grant is fail-closed
      const futureIso = new Date(Date.now() + 48 * 3600 * 1000).toISOString();
      assert.equal(canSeatViewClient(approved.state, snoop, 'client-team', futureIso).allowed, false);

      // Revoke grant -> immediately denied
      const revoked = revokeAccessGrant(dir, { grantId: approved.grant.grantId, actorSeatId: 'seat-partner', actorRole: 'partner', workstation: 'PARTNER-PC' });
      assert.equal(canSeatViewClient(revoked, snoop, 'client-team').allowed, false);

      // Grant expiry helper checks
      assert.ok(computeGrantExpiry('session', '2026-12-26T00:00:00.000Z') !== null);
      assert.equal(computeGrantExpiry('permanent', '2026-12-26T00:00:00.000Z'), null);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('maintains hash-chained workstation audit log and detects all 3 snooping alert classes', () => {
    const dir = mkdtempSync(join(tmpdir(), 'sa-snoop-r6-'));
    try {
      setClientAclPolicy(dir, {
        clientId: 'client-vip',
        tier: 'partner_only',
        actorSeatId: 'seat-partner',
        workstation: 'PARTNER-PC',
      });

      const baseMs = Date.parse('2026-12-26T10:00:00.000Z');
      // 3 rapid denied attempts on VIP client from WORKSTATION-07
      for (let i = 0; i < 3; i += 1) {
        appendClientAccessAudit(dir, {
          seatId: 'seat-snoop',
          clientId: 'client-vip',
          action: 'denied',
          detail: 'Attempted open',
          workstation: 'WORKSTATION-07',
          timestamp: new Date(baseMs + i * 30_000).toISOString(),
        });
      }
      // Burst of 5 distinct clients in 2 minutes
      for (let i = 0; i < 5; i += 1) {
        appendClientAccessAudit(dir, {
          seatId: 'seat-snoop',
          clientId: `client-${i}`,
          action: 'view',
          detail: 'Opened file',
          workstation: 'WORKSTATION-07',
          timestamp: new Date(baseMs + (i + 5) * 15_000).toISOString(),
        });
      }

      const chain = verifyClientAccessAuditChain(dir);
      assert.equal(chain.valid, true);
      assert.equal(chain.count, 9);

      const entries = readClientAccessAudit(dir);
      const state = loadClientAclState(dir);
      const alerts = detectSnoopingAlerts(entries, state, { partnerSeatIds: new Set(['seat-partner']) });
      const kinds = new Set(alerts.map((a) => a.kind));
      assert.ok(kinds.has('repeated_denied_attempts'));
      assert.ok(kinds.has('unassigned_client_access'));
      assert.ok(kinds.has('unrelated_client_burst'));
      assert.ok(alerts.every((a) => a.workstation === 'WORKSTATION-07'));

      // FM-029: reject NaN/negative thresholds
      assert.throws(() => detectSnoopingAlerts(entries, state, { deniedThreshold: Number.NaN }), /positive finite/);
      assert.throws(() => detectSnoopingAlerts(entries, state, { burstDistinctClients: 0 }), /positive finite/);

      // Tamper detection on audit log
      const logPath = join(dir, 'client-access-audit.jsonl');
      const tampered = readFileSync(logPath, 'utf8').replace('WORKSTATION-07', 'FAKE-PC');
      writeFileSync(logPath, tampered, 'utf8');
      const badChain = verifyClientAccessAuditChain(dir);
      assert.equal(badChain.valid, false);
      assert.ok(badChain.error?.includes('Tampered hash'));

      // Seq mismatch & prevHash mismatch branches
      const parsedLines = readFileSync(logPath, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as Record<string, unknown>);
      parsedLines[0] = { ...parsedLines[0], seq: 99 };
      writeFileSync(logPath, `${parsedLines.map((x) => JSON.stringify(x)).join('\n')}\n`, 'utf8');
      assert.equal(verifyClientAccessAuditChain(dir).valid, false);
      parsedLines[0] = { ...parsedLines[0], seq: 1, prevHash: 'f'.repeat(64) };
      writeFileSync(logPath, `${parsedLines.map((x) => JSON.stringify(x)).join('\n')}\n`, 'utf8');
      assert.equal(verifyClientAccessAuditChain(dir).valid, false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('rejects malformed ACL store files, invalid inputs, duplicate decisions, and unauthorized revokes', () => {
    const dir = mkdtempSync(join(tmpdir(), 'sa-acl-err-'));
    try {
      assert.throws(() => setClientAclPolicy(dir, { clientId: '', tier: 'standard', actorSeatId: 'p1' }));
      assert.throws(() => setClientAclPolicy(dir, { clientId: 'c1', tier: 'bad' as 'standard', actorSeatId: 'p1' }));
      assert.throws(() => createAccessRequest(dir, { seatId: '', seatName: '', clientId: 'c1', reason: 'x' }));
      assert.throws(() => decideAccessRequest(dir, { requestId: 'missing', decision: 'deny', actorSeatId: 'p1', actorRole: 'partner' }));

      const req = createAccessRequest(dir, { seatId: 's1', seatName: '', clientId: 'c1', reason: 'Need access' });
      const denied = decideAccessRequest(dir, { requestId: req.request.requestId, decision: 'deny', actorSeatId: 'p1', actorRole: 'partner' });
      assert.equal(denied.request.status, 'denied');
      assert.throws(() => decideAccessRequest(dir, { requestId: req.request.requestId, decision: 'approve', actorSeatId: 'p1', actorRole: 'partner' }));

      assert.throws(() => revokeAccessGrant(dir, { grantId: 'g1', actorSeatId: 's1', actorRole: 'bookkeeper' }));
      assert.throws(() => revokeAccessGrant(dir, { grantId: 'missing', actorSeatId: 'p1', actorRole: 'partner' }));

      writeFileSync(join(dir, 'client-acls.json'), '[]', 'utf8');
      assert.throws(() => loadClientAclState(dir), /Corrupt/);
      writeFileSync(join(dir, 'client-acls.json'), '{"schemaVersion":"old"}', 'utf8');
      assert.throws(() => loadClientAclState(dir), /Unsupported/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
