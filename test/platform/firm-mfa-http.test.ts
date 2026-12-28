import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { totpAt } from '../../src/firm-server/totp.ts';
import { startSaUiServer } from '../../src/ui/server.ts';

function makeTempDir(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

async function apiReq(
  baseUrl: string,
  csrf: string,
  method: string,
  path: string,
  body?: unknown,
): Promise<{ status: number; data: Record<string, unknown> }> {
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: method === 'GET' ? {} : { 'Content-Type': 'application/json', 'X-Sovereign-CSRF': csrf },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await res.text();
  let data: Record<string, unknown>;
  try {
    data = JSON.parse(text) as Record<string, unknown>;
  } catch {
    data = { raw: text };
  }
  return { status: res.status, data };
}

describe('Firm Server offline TOTP HTTP and /firm UI', () => {
  it('enrolls TOTP over HTTP, requires a second factor, and records Partner reset on the audit log', async () => {
    const workDir = makeTempDir('sov-totp-http-work-');
    const dataDir = makeTempDir('sov-totp-http-data-');
    const srv = await startSaUiServer({ dir: workDir, dataDir, port: 0 });
    try {
      const upg = await apiReq(srv.url, srv.csrfToken, 'POST', '/api/firm-server/upgrade', {
        firmName: 'Harbor CPAs',
        adminUsername: 'partner',
        adminPassword: 'StrongPassword123!',
      });
      assert.equal(upg.status, 201);

      const addSeat = await apiReq(srv.url, srv.csrfToken, 'POST', '/api/firm-server/seats', {
        username: 'staff1',
        password: 'StaffPassword123!',
        role: 'preparer',
      });
      assert.equal(addSeat.status, 201);

      const page = await (await fetch(`${srv.url}/firm-server`)).text();
      assert.ok(page.includes('Turn On 2-Step Verification (Offline TOTP)'));
      assert.ok(page.includes('Print / Save Recovery Codes'));
      assert.ok(page.includes('Partner Local Reset'));
      assert.ok(page.includes('firm-login-totp'));

      const badConfirm = await apiReq(srv.url, srv.csrfToken, 'POST', '/api/firm-server/totp/confirm', { code: '000000' });
      assert.equal(badConfirm.status, 400);
      const begin = await apiReq(srv.url, srv.csrfToken, 'POST', '/api/firm-server/totp/begin', {});
      assert.equal(begin.status, 200);
      const beginAgain = await apiReq(srv.url, srv.csrfToken, 'POST', '/api/firm-server/totp/begin', {});
      assert.equal(beginAgain.status, 200);
      const secret = typeof begin.data['secretBase32'] === 'string' ? begin.data['secretBase32'] : '';
      const uri = typeof begin.data['otpauthUri'] === 'string' ? begin.data['otpauthUri'] : '';
      const codes = begin.data['recoveryCodes'] as string[];
      assert.equal(secret.length > 0, true);
      assert.equal(uri.startsWith('otpauth://totp/'), true);
      assert.equal(codes.length, 8);

      const secret2 = typeof beginAgain.data['secretBase32'] === 'string' ? beginAgain.data['secretBase32'] : secret;
      const codes2 = (beginAgain.data['recoveryCodes'] as string[] | undefined) ?? codes;
      const confirmCode = totpAt(secret2, Math.floor(Date.now() / 1000));
      const confirm = await apiReq(srv.url, srv.csrfToken, 'POST', '/api/firm-server/totp/confirm', { code: confirmCode });
      assert.equal(confirm.status, 200);
      const beginEnabled = await apiReq(srv.url, srv.csrfToken, 'POST', '/api/firm-server/totp/begin', {});
      assert.equal(beginEnabled.status, 400);

      await apiReq(srv.url, srv.csrfToken, 'POST', '/api/firm-server/logout', {});
      const missing = await apiReq(srv.url, srv.csrfToken, 'POST', '/api/firm-server/login', {
        username: 'partner',
        password: 'StrongPassword123!',
      });
      assert.equal(missing.status, 401);

      const recovered = await apiReq(srv.url, srv.csrfToken, 'POST', '/api/firm-server/login', {
        username: 'partner',
        password: 'StrongPassword123!',
        recoveryCode: codes2[0],
      });
      assert.equal(recovered.status, 200);

      const reuse = await apiReq(srv.url, srv.csrfToken, 'POST', '/api/firm-server/login', {
        username: 'partner',
        password: 'StrongPassword123!',
        recoveryCode: codes2[0],
      });
      assert.equal(reuse.status, 401);

      const reset = await apiReq(srv.url, srv.csrfToken, 'POST', '/api/firm-server/partner-reset', {
        username: 'staff1',
        resetTotp: true,
        resetPassword: true,
      });
      assert.equal(reset.status, 200);
      const resetMissing = await apiReq(srv.url, srv.csrfToken, 'POST', '/api/firm-server/partner-reset', {
        username: 'nobody',
        resetTotp: true,
        resetPassword: false,
      });
      assert.equal(resetMissing.status, 400);
      const resetNeither = await apiReq(srv.url, srv.csrfToken, 'POST', '/api/firm-server/partner-reset', {
        username: 'staff1',
        resetTotp: false,
        resetPassword: false,
      });
      assert.equal(resetNeither.status, 400);
      assert.equal(typeof reset.data['temporaryPassword'], 'string');

      const status = await apiReq(srv.url, srv.csrfToken, 'GET', '/api/firm-server/status');
      const audit = status.data['recentAudit'] as { action: string }[];
      assert.equal(audit.some((e) => e.action === 'seat.partner-reset'), true);

      const unauthBegin = await apiReq(srv.url, srv.csrfToken, 'POST', '/api/firm-server/logout', {});
      assert.equal(unauthBegin.status, 200);
      assert.equal((await apiReq(srv.url, srv.csrfToken, 'POST', '/api/firm-server/totp/begin', {})).status, 401);
      assert.equal((await apiReq(srv.url, srv.csrfToken, 'POST', '/api/firm-server/totp/confirm', { code: '123456' })).status, 401);
      assert.equal((await apiReq(srv.url, srv.csrfToken, 'POST', '/api/firm-server/partner-reset', { username: 'staff1' })).status, 401);

      const relog = await apiReq(srv.url, srv.csrfToken, 'POST', '/api/firm-server/login', {
        username: 'partner',
        password: 'StrongPassword123!',
        recoveryCode: codes2[1],
      });
      assert.equal(relog.status, 200);
      for (const p of ['/api/firm-server/totp/confirm', '/api/firm-server/partner-reset']) {
        const bad = await fetch(`${srv.url}${p}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Sovereign-CSRF': srv.csrfToken },
          body: '{bad',
        });
        assert.equal(bad.status, 400);
      }
      const nonString = await apiReq(srv.url, srv.csrfToken, 'POST', '/api/firm-server/totp/confirm', { code: 123456 });
      assert.equal(nonString.status, 400);
    } finally {
      await srv.close();
      rmSync(workDir, { recursive: true, force: true });
      rmSync(dataDir, { recursive: true, force: true });
    }
  });
});
