import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  activateLicenseKey,
  buildPaidCheckoutIntent,
  clearLicenseActivation,
  getActiveLicenseStatus,
  recordTermsAcceptance,
} from '../src/compliance/index.ts';
import { startSaUiServer } from '../src/ui/index.ts';

function makeTmpDir(): string {
  return mkdtempSync(join(tmpdir(), 'sov-license-test-'));
}

function makeSignedKey(payload: Record<string, unknown>): { readonly key: string; readonly publicKeyPem: string } {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const payloadB64 = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sigB64 = sign(null, Buffer.from(`SOV1.${payloadB64}`, 'ascii'), privateKey).toString('base64url');
  return {
    key: `SOV1.${payloadB64}.${sigB64}`,
    publicKeyPem: publicKey.export({ type: 'spki', format: 'pem' }).toString(),
  };
}

describe('Round 3 — Paid License / EULA / Indemnity Checkout & Offline Ed25519 Activation', () => {
  it('blocks checkout handoff fail-closed until local EULA & B2B indemnity are accepted', () => {
    const dir = makeTmpDir();
    try {
      const blocked = buildPaidCheckoutIntent(dir, {
        appSlug: 'sovereign-accounting',
        scale: 'practice',
        billingCycle: 'upfront',
      });
      assert.equal(blocked.ok, false);
      if (!blocked.ok) assert.equal(blocked.reason, 'EULA_ACCEPTANCE_REQUIRED');

      recordTermsAcceptance(dir, { acceptedBy: 'Jane CPA', firmName: 'Bayou CPAs LLC', appVersion: '0.1.0' });
      const allowed = buildPaidCheckoutIntent(dir, {
        appSlug: 'sovereign-accounting',
        scale: 'firm',
        billingCycle: 'annual',
        action: 'upgrade',
        modules: ['tax-prep', 'payroll', 'tax-prep'],
      });
      assert.equal(allowed.ok, true);
      if (allowed.ok) {
        assert.equal(allowed.telemetrySent, false);
        assert.deepEqual(allowed.modules, ['payroll', 'tax-prep']);
        assert.ok(allowed.checkoutUrl.startsWith('https://infinitesystems.org/account?'));
        assert.ok(allowed.checkoutUrl.includes('eula_sha256='));
        assert.ok(!allowed.checkoutUrl.includes('Jane'));
        assert.ok(!allowed.checkoutUrl.includes('Bayou'));
      }

      // Tamper with stored acceptance record -> must require re-acceptance fail-closed
      const termsFile = join(dir, '.sovereign', 'terms-acceptance.json');
      const raw = JSON.parse(readFileSync(termsFile, 'utf8')) as Record<string, unknown>;
      raw['firmName'] = 'Tampered LLC';
      writeFileSync(termsFile, JSON.stringify(raw));
      const tampered = buildPaidCheckoutIntent(dir, {
        appSlug: 'sovereign-accounting',
        scale: 'personal',
        billingCycle: 'upfront',
      });
      assert.equal(tampered.ok, false);
      if (!tampered.ok) assert.equal(tampered.reason, 'EULA_REACCEPTANCE_REQUIRED');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('rejects invalid checkout inputs fail-closed', () => {
    const dir = makeTmpDir();
    try {
      const badSlug = buildPaidCheckoutIntent(dir, { appSlug: 'BAD SLUG!', scale: 'personal', billingCycle: 'upfront' });
      assert.equal(badSlug.ok, false);
      const badMod = buildPaidCheckoutIntent(dir, { appSlug: 'sovereign-accounting', scale: 'personal', billingCycle: 'upfront', modules: ['not-a-module'] });
      assert.equal(badMod.ok, false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('activates Ed25519 keys offline with zero PII persistence, supports perpetual fallback, and detects tampering', () => {
    const dir = makeTmpDir();
    try {
      const { key, publicKeyPem } = makeSignedKey({
        licenseId: 'lic-001',
        productSku: 'sovereign-suite-firm',
        tier: 'full-practice',
        email: 'private-buyer@example.com',
        issuedAt: 1766707200,
        expiresAt: null,
        license_type: 'subscription',
        entitled_through: '2026-12-31',
        snapshot_branch: '0.1',
      });

      const activated = activateLicenseKey(dir, key, publicKeyPem);
      assert.equal(activated.tier, 'full_practice');
      assert.equal(activated.perpetualFallbackGuaranteed, true);

      const onDisk = readFileSync(join(dir, 'license-activation.json'), 'utf8');
      assert.ok(!onDisk.includes('private-buyer@example.com'));

      const active = getActiveLicenseStatus(dir, publicKeyPem, '2026-12-26');
      assert.equal(active.status, 'active');
      assert.equal(active.tier, 'full_practice');

      const lapsed = getActiveLicenseStatus(dir, publicKeyPem, '2027-02-01');
      assert.equal(lapsed.status, 'perpetual-fallback');
      assert.equal(lapsed.tier, 'full_practice');
      assert.equal(lapsed.perpetualFallbackGuaranteed, true);

      // Tamper with stored key on disk -> fails closed to tampered/free
      writeFileSync(
        join(dir, 'license-activation.json'),
        JSON.stringify({ ...activated, licenseKey: key.slice(0, -4) + 'AAAA' }),
      );
      const tampered = getActiveLicenseStatus(dir, publicKeyPem);
      assert.equal(tampered.status, 'tampered');
      assert.equal(tampered.tier, 'free');

      const cleared = clearLicenseActivation(dir);
      assert.equal(cleared.status, 'community');
      assert.throws(() => activateLicenseKey(dir, 'SOV1.bad.sig', publicKeyPem));
      assert.throws(() => activateLicenseKey(dir, '   ', publicKeyPem));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('refuses symlinked license file on clearLicenseActivation (FM-031)', () => {
    const dir = makeTmpDir();
    try {
      const target = join(dir, 'outside.txt');
      writeFileSync(target, 'keep');
      symlinkSync(target, join(dir, 'license-activation.json'));
      assert.throws(() => clearLicenseActivation(dir));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('serves /license and /api/license/* end to end inside sa ui', async () => {
    const dir = makeTmpDir();
    const { key, publicKeyPem } = makeSignedKey({
      licenseId: 'lic-ui-001',
      productSku: 'sovereign-suite-practice',
      tier: 'complex',
      issuedAt: 1766707200,
      expiresAt: null,
      license_type: 'perpetual_snapshot',
      entitled_through: '2027-12-31',
    });
    const ui = await startSaUiServer({ dir, dataDir: dir, licensePublicKey: publicKeyPem });
    try {
      const page = await fetch(`${ui.url}/license`);
      assert.equal(page.status, 200);
      assert.ok((await page.text()).includes('EULA &amp; B2B/CPA Indemnity Gate'));

      const preEula = await fetch(`${ui.url}/api/license/checkout-intent`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Sovereign-CSRF': ui.csrfToken },
        body: JSON.stringify({ scale: 'practice', billingCycle: 'upfront' }),
      });
      assert.equal(preEula.status, 412);

      const acceptRes = await fetch(`${ui.url}/api/terms/accept`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Sovereign-CSRF': ui.csrfToken },
        body: JSON.stringify({ accepted: true, acceptedBy: 'Test CPA' }),
      });
      assert.equal(acceptRes.status, 200);

      const postEula = await fetch(`${ui.url}/api/license/checkout-intent`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Sovereign-CSRF': ui.csrfToken },
        body: JSON.stringify({ scale: 'practice', billingCycle: 'annual', action: 'checkout' }),
      });
      assert.equal(postEula.status, 200);
      const checkoutJson = (await postEula.json()) as { ok: boolean; checkoutUrl: string };
      assert.equal(checkoutJson.ok, true);
      assert.ok(checkoutJson.checkoutUrl.includes('scale=practice'));

      const actRes = await fetch(`${ui.url}/api/license/activate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Sovereign-CSRF': ui.csrfToken },
        body: JSON.stringify({ licenseKey: key }),
      });
      assert.equal(actRes.status, 200);

      const stRes = await fetch(`${ui.url}/api/license/status`);
      assert.equal(stRes.status, 200);
      const stJson = (await stRes.json()) as { license: { status: string; tier: string } };
      assert.equal(stJson.license.status, 'active');
      assert.equal(stJson.license.tier, 'complex');

      const deactRes = await fetch(`${ui.url}/api/license/deactivate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Sovereign-CSRF': ui.csrfToken },
        body: JSON.stringify({}),
      });
      assert.equal(deactRes.status, 200);
    } finally {
      await ui.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
