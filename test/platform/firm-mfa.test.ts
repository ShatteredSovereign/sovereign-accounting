import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import {
  addFirmSeat,
  beginTotpEnrollment,
  confirmTotpEnrollment,
  consumeRecoveryCode,
  generateRecoveryCodes,
  generateTotpSecret,
  hashRecoveryCode,
  loadFirmServerState,
  loginFirmSeat,
  partnerResetSeat,
  readFirmAuditEntries,
  totpAt,
  upgradeToFirmServer,
  verifyFirmAuditChain,
  verifyTotp,
} from '../../src/firm-server/index.ts';
import { decodeBase32, encodeBase32 } from '../../src/firm-server/totp.ts';

const RFC_SECRET_ASCII = '12345678901234567890';
const RFC_SECRET_BASE32 = encodeBase32(Buffer.from(RFC_SECRET_ASCII, 'ascii'));

function makeTempDir(): string {
  return mkdtempSync(join(tmpdir(), 'sov-totp-'));
}

function enrollSeat(dir: string, seatId: string): { secret: string; codes: readonly string[] } {
  const offer = beginTotpEnrollment(dir, seatId);
  const code = totpAt(offer.secretBase32, Math.floor(Date.now() / 1000));
  confirmTotpEnrollment(dir, seatId, code);
  return { secret: offer.secretBase32, codes: offer.recoveryCodes };
}

describe('Offline RFC 6238 TOTP, recovery codes, and Partner local reset', () => {
  it('matches RFC 6238 SHA-1 test vectors and rejects invalid or replayed codes', () => {
    assert.equal(RFC_SECRET_BASE32, 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ');
    assert.equal(totpAt(RFC_SECRET_BASE32, 59), '287082');
    assert.equal(totpAt(RFC_SECRET_BASE32, 1111111109), '081804');
    assert.equal(totpAt(RFC_SECRET_BASE32, 1111111111), '050471');
    assert.equal(totpAt(RFC_SECRET_BASE32, 1234567890), '005924');
    assert.equal(totpAt(RFC_SECRET_BASE32, 2000000000), '279037');
    assert.equal(decodeBase32(RFC_SECRET_BASE32).toString('ascii'), RFC_SECRET_ASCII);

    const ok = verifyTotp({ secretBase32: RFC_SECRET_BASE32, code: '287082', unixSeconds: 59 });
    assert.equal(ok.ok, true);
    assert.equal(ok.step, 1);

    const skew = verifyTotp({ secretBase32: RFC_SECRET_BASE32, code: totpAt(RFC_SECRET_BASE32, 30), unixSeconds: 59, window: 1 });
    assert.equal(skew.ok, true);

    const bad = verifyTotp({ secretBase32: RFC_SECRET_BASE32, code: '000000', unixSeconds: 59 });
    assert.equal(bad.ok, false);
    assert.equal(verifyTotp({ secretBase32: RFC_SECRET_BASE32, code: 'abcdef', unixSeconds: 59 }).ok, false);
    assert.equal(verifyTotp({ secretBase32: RFC_SECRET_BASE32, code: '287082', unixSeconds: 59, window: -1 }).ok, false);

    const replay = verifyTotp({
      secretBase32: RFC_SECRET_BASE32,
      code: '287082',
      unixSeconds: 59,
      lastAcceptedStep: 1,
    });
    assert.equal(replay.ok, false);

    const generated = generateTotpSecret();
    assert.equal(generated.length >= 32, true);
    assert.throws(() => decodeBase32(''));
    assert.throws(() => decodeBase32('!!!!'));
  });

  it('stores only salted recovery hashes, burns each code once, and never writes plaintext codes', () => {
    const issued = generateRecoveryCodes();
    assert.equal(issued.plaintext.length, 8);
    assert.equal(issued.digests.length, 8);
    for (const code of issued.plaintext) {
      assert.match(code, /^[A-Z2-9]{4}-[A-Z2-9]{4}$/);
    }
    const first = issued.plaintext[0]!;
    const consumed = consumeRecoveryCode(issued.digests, first.toLowerCase());
    assert.equal(consumed.ok, true);
    assert.equal(consumed.next[0]?.used, true);
    assert.equal(consumeRecoveryCode(consumed.next, first).ok, false);
    assert.equal(consumeRecoveryCode(issued.digests, 'ZZZZ-ZZZZ').ok, false);
    assert.throws(() => hashRecoveryCode('short'));
  });

  it('requires TOTP or a recovery code at login, blocks replay, and lets a Partner reset a locked seat', () => {
    const dir = makeTempDir();
    try {
      const upg = upgradeToFirmServer(dir, {
        firmName: 'Northwind CPAs',
        adminUsername: 'partner1',
        adminDisplayName: 'Pat Partner',
        adminPassword: 'PartnerSecretPassword1!',
      });
      const staff = addFirmSeat(dir, {
        actorSeatId: upg.adminSeat.seatId,
        username: 'staff1',
        displayName: 'Staff One',
        password: 'StaffPassword1!',
        role: 'preparer',
      });

      const enrolled = enrollSeat(dir, staff.seatId);
      assert.throws(() => loginFirmSeat(dir, 'staff1', 'StaffPassword1!'));
      const live = totpAt(enrolled.secret, Math.floor(Date.now() / 1000));
      const login = loginFirmSeat(dir, 'staff1', 'StaffPassword1!', { totpCode: live });
      assert.equal(login.seat.username, 'staff1');
      assert.equal(login.seat.totpEnabled, true);
      assert.throws(() => loginFirmSeat(dir, 'staff1', 'StaffPassword1!', { totpCode: live }));

      const recovered = loginFirmSeat(dir, 'staff1', 'StaffPassword1!', { recoveryCode: enrolled.codes[0]! });
      assert.equal(recovered.seat.seatId, staff.seatId);
      assert.throws(() => loginFirmSeat(dir, 'staff1', 'StaffPassword1!', { recoveryCode: enrolled.codes[0]! }));

      const raw = readFileSync(join(dir, '.sovereign', 'firm-server.json'), 'utf8');
      for (const code of enrolled.codes) {
        assert.equal(raw.includes(code), false);
        assert.equal(raw.includes(code.replace('-', '')), false);
      }
      assert.equal(raw.includes('StaffPassword1!'), false);

      assert.throws(() =>
        partnerResetSeat(dir, {
          actorSeatId: staff.seatId,
          targetUsername: 'staff1',
          resetTotp: true,
          resetPassword: true,
        }),
      );
      assert.throws(() =>
        partnerResetSeat(dir, {
          actorSeatId: upg.adminSeat.seatId,
          targetUsername: 'staff1',
          resetTotp: false,
          resetPassword: false,
        }),
      );

      const reset = partnerResetSeat(dir, {
        actorSeatId: upg.adminSeat.seatId,
        targetUsername: 'staff1',
        resetTotp: true,
        resetPassword: true,
      });
      assert.equal(reset.seat.totpEnabled, false);
      assert.ok(reset.temporaryPassword);
      const tempPassword = reset.temporaryPassword ?? '';
      const after = loginFirmSeat(dir, 'staff1', tempPassword);
      assert.equal(after.seat.username, 'staff1');
      assert.equal(loadFirmServerState(dir).seats.find((s) => s.seatId === staff.seatId)?.totpEnabled, false);

      const actions = readFirmAuditEntries(dir).map((e) => e.action);
      assert.equal(actions.includes('totp.enroll.begin'), true);
      assert.equal(actions.includes('totp.enroll.confirm'), true);
      assert.equal(actions.includes('seat.partner-reset'), true);
      assert.equal(verifyFirmAuditChain(dir).ok, true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('rejects confirming TOTP before enrollment and enabling twice', () => {
    const dir = makeTempDir();
    try {
      const upg = upgradeToFirmServer(dir, {
        firmName: 'Solo Firm',
        adminUsername: 'partner1',
        adminDisplayName: 'Pat',
        adminPassword: 'PartnerSecretPassword1!',
      });
      assert.throws(() => confirmTotpEnrollment(dir, upg.adminSeat.seatId, '123456'));
      enrollSeat(dir, upg.adminSeat.seatId);
      assert.throws(() => beginTotpEnrollment(dir, upg.adminSeat.seatId));
      assert.throws(() => beginTotpEnrollment(dir, 'missing-seat'));
      const solo = makeTempDir();
      try {
        assert.throws(() => beginTotpEnrollment(solo, 'seat'));
        assert.throws(() =>
          partnerResetSeat(solo, {
            actorSeatId: 'seat',
            targetUsername: 'x',
            resetTotp: true,
            resetPassword: false,
          }),
        );
      } finally {
        rmSync(solo, { recursive: true, force: true });
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
