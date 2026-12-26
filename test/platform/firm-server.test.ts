import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import {
  addFirmSeat,
  approvePreparedWork,
  assertSegregationOfDuties,
  canSeatAccess,
  hashPassword,
  isFirmRole,
  loadFirmServerState,
  loginFirmSeat,
  logoutFirmSession,
  readFirmAuditEntries,
  recordPreparedWork,
  upgradeToFirmServer,
  verifyFirmAuditChain,
  verifyFirmSession,
  verifyPassword,
} from '../../src/firm-server/index.ts';

function makeTempDir(): string {
  return mkdtempSync(join(tmpdir(), 'sov-firm-'));
}

describe('Self-Hosted Firm Server, Local Login, RBAC & Segregation of Duties', () => {
  it('runs Personal & Solo Business with zero login by default and hashes passwords with scrypt', () => {
    const dir = makeTempDir();
    try {
      const state = loadFirmServerState(dir);
      assert.equal(state.mode, 'solo-business');
      assert.equal(state.authRequired, false);
      assert.equal(state.seats.length, 0);

      assert.throws(() => hashPassword('short'));
      const digest = hashPassword('CorrectHorseBattery99!');
      assert.equal(verifyPassword('CorrectHorseBattery99!', digest.salt, digest.hash), true);
      assert.equal(verifyPassword('WrongPassword99!', digest.salt, digest.hash), false);
      assert.equal(verifyPassword('', digest.salt, digest.hash), false);
      assert.equal(isFirmRole('partner'), true);
      assert.equal(isFirmRole('superadmin'), false);
      assert.throws(() => loginFirmSeat(dir, 'nobody', 'Password123!'));
      assert.throws(() => addFirmSeat(dir, { actorSeatId: 's1', username: 'u', displayName: 'U', password: 'Password123!', role: 'preparer' }));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('upgrades to Multi-Seat Firm Server, enforces RBAC, segregation of duties, and tamper-evident audit chain', () => {
    const dir = makeTempDir();
    try {
      const upg = upgradeToFirmServer(dir, {
        firmName: 'Castille & Partners CPAs',
        adminUsername: 'partner1',
        adminDisplayName: 'Managing Partner',
        adminPassword: 'PartnerSecretPassword1!',
      });
      assert.equal(upg.state.mode, 'firm-server');
      assert.equal(upg.state.authRequired, true);
      assert.equal(verifyFirmSession(dir, upg.token)?.username, 'partner1');

      // Zero plaintext passwords on disk
      const rawJson = readFileSync(join(dir, '.sovereign', 'firm-server.json'), 'utf8');
      assert.equal(rawJson.includes('PartnerSecretPassword1!'), false);

      // Cannot upgrade twice
      assert.throws(() =>
        upgradeToFirmServer(dir, {
          firmName: 'Again',
          adminUsername: 'p2',
          adminDisplayName: 'P2',
          adminPassword: 'AnotherPassword1!',
        }),
      );

      // Add scoped preparer and reviewer seats
      const preparer = addFirmSeat(dir, {
        actorSeatId: upg.adminSeat.seatId,
        username: 'prep1',
        displayName: 'Staff Preparer',
        password: 'PreparerPassword1!',
        role: 'preparer',
        allowedClientIds: ['client-a'],
        allowedModules: ['core-accounting', 'tax-export'],
      });
      const reviewer = addFirmSeat(dir, {
        actorSeatId: upg.adminSeat.seatId,
        username: 'rev1',
        displayName: 'Senior Reviewer',
        password: 'ReviewerPassword1!',
        role: 'reviewer',
        allowedClientIds: ['client-a'],
      });

      // Duplicate username rejected; non-partner cannot create seats
      assert.throws(() =>
        addFirmSeat(dir, {
          actorSeatId: upg.adminSeat.seatId,
          username: 'prep1',
          displayName: 'Dup',
          password: 'Password1234!',
          role: 'bookkeeper',
        }),
      );
      assert.throws(() =>
        addFirmSeat(dir, {
          actorSeatId: preparer.seatId,
          username: 'unauthorized',
          displayName: 'No',
          password: 'Password1234!',
          role: 'read-only',
        }),
      );

      // RBAC client & module scope enforcement
      const loaded = loadFirmServerState(dir);
      const prepFull = loaded.seats.find((s) => s.seatId === preparer.seatId)!;
      assert.equal(canSeatAccess(prepFull, { permission: 'return:prepare', clientId: 'client-a', moduleId: 'tax-export' }).allowed, true);
      assert.equal(canSeatAccess(prepFull, { permission: 'return:prepare', clientId: 'client-b' }).allowed, false);
      assert.equal(canSeatAccess(prepFull, { permission: 'books:read', moduleId: 'local-payroll' }).allowed, false);
      assert.equal(canSeatAccess({ ...prepFull, active: false }, { permission: 'books:read' }).allowed, false);

      // Login & logout
      const login = loginFirmSeat(dir, 'prep1', 'PreparerPassword1!');
      assert.equal(verifyFirmSession(dir, login.token)?.username, 'prep1');
      assert.equal(logoutFirmSession(dir, login.token), true);
      assert.equal(logoutFirmSession(dir, login.token), false);
      assert.equal(verifyFirmSession(dir, login.token), null);
      assert.throws(() => loginFirmSeat(dir, 'prep1', 'WrongPassword!'));

      // Segregation of duties: preparer cannot approve own tax return; reviewer can!
      recordPreparedWork(dir, { workId: 'ret-2025-a', kind: 'tax-return', clientId: 'client-a', preparerSeatId: preparer.seatId });
      assert.throws(() => assertSegregationOfDuties(preparer.seatId, preparer.seatId, 'tax-return'));
      // Even if partner prepares work, partner cannot self-approve!
      recordPreparedWork(dir, { workId: 'lock-2025-q4', kind: 'period-lock', clientId: 'client-a', preparerSeatId: upg.adminSeat.seatId });
      assert.throws(() => approvePreparedWork(dir, 'lock-2025-q4', upg.adminSeat.seatId));

      const lockApproved = approvePreparedWork(dir, 'lock-2025-q4', reviewer.seatId);
      assert.equal(lockApproved.approvedBySeatId, reviewer.seatId);
      assert.throws(() => addFirmSeat(dir, { actorSeatId: upg.adminSeat.seatId, username: 'badrole', displayName: 'B', password: 'Password123!', role: 'wizard' as 'preparer' }));
      assert.throws(() => addFirmSeat(dir, { actorSeatId: upg.adminSeat.seatId, username: '   ', displayName: 'B', password: 'Password123!', role: 'preparer' }));
      assert.throws(() => recordPreparedWork(dir, { workId: 'w-denied', kind: 'tax-return', clientId: 'client-b', preparerSeatId: preparer.seatId }));
      const approved = approvePreparedWork(dir, 'ret-2025-a', reviewer.seatId);
      assert.equal(approved.approvedBySeatId, reviewer.seatId);

      // Verify hash-chained audit log & tamper detection
      const chain = verifyFirmAuditChain(dir);
      assert.equal(chain.ok, true);
      assert.ok(readFirmAuditEntries(dir).length >= 5);

      const auditFile = join(dir, '.sovereign', 'firm-audit.jsonl');
      const lines = readFileSync(auditFile, 'utf8').trim().split('\n');
      lines[0] = lines[0]!.replace('firm-server.upgrade', 'tampered.action');
      writeFileSync(auditFile, `${lines.join('\n')}\n`, 'utf8');
      assert.equal(verifyFirmAuditChain(dir).ok, false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
