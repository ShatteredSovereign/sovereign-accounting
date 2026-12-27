import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign, type KeyObject } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { main, type Io } from '../src/cli/main.ts';
import {
  activateLicenseKey,
  getActiveLicenseStatus,
} from '../src/compliance/index.ts';
import {
  EMBEDDED_LICENSE_PUBLIC_KEY,
  EMBEDDED_LICENSE_PUBLIC_KEY_SHA256,
  resolveLicensePublicKey,
  resolveRuntimeLicensePublicKey,
} from '../src/support/license-public-key.ts';
import { loadLicensePublicKey } from '../src/support/licensing.ts';
import {
  licenseSkuEntitlesAccounting,
  readVerifiedProductSku,
  skuCoversAccounting,
} from '../src/support/product-entitlement.ts';
import { startSaUiServer } from '../src/ui/index.ts';

const pair = generateKeyPairSync('ed25519');
const PUBLIC_RAW = String(pair.publicKey.export({ format: 'jwk' }).x);

function tmpDir(): string {
  return mkdtempSync(join(tmpdir(), 'sa-license-'));
}

function makeKey(payload: Record<string, unknown>, privateKey: KeyObject = pair.privateKey): string {
  const payloadB64 = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const body = `SOV1.${payloadB64}`;
  return `${body}.${sign(null, Buffer.from(body, 'ascii'), privateKey).toString('base64url')}`;
}

const BASE = {
  licenseId: 'lic_acct_1',
  productSku: 'sovereign-accounting',
  tier: 'standard',
  email: 'buyer@example.com',
  issuedAt: 1_766_707_200,
  expiresAt: null,
  license_type: 'perpetual_snapshot',
  entitled_through: '2026-12-31',
  snapshot_branch: '0.1',
};

function capture(): { out: string[]; err: string[]; io: Io } {
  const out: string[] = [];
  const err: string[] = [];
  return {
    out,
    err,
    io: {
      out: (t) => { out.push(t); },
      err: (t) => { err.push(t); },
      interactive: false,
      prompt: () => Promise.resolve(''),
    },
  };
}

describe('embedded production license public key', () => {
  it('decodes to 32 raw Ed25519 bytes whose SHA-256 matches the published digest', () => {
    const raw = Buffer.from(EMBEDDED_LICENSE_PUBLIC_KEY, 'base64url');
    assert.equal(raw.length, 32);
    assert.equal(createHash('sha256').update(raw).digest('hex'), EMBEDDED_LICENSE_PUBLIC_KEY_SHA256);
    assert.equal(EMBEDDED_LICENSE_PUBLIC_KEY_SHA256, '74d65266fa2161c48c1772d89241ca4c1fa374d7a24eb7806839d21573742965');
    assert.equal(resolveLicensePublicKey(), EMBEDDED_LICENSE_PUBLIC_KEY);
    assert.notEqual(loadLicensePublicKey(EMBEDDED_LICENSE_PUBLIC_KEY), null);
  });

  it('lets file, env, and explicit overrides win over the embedded key', () => {
    const dir = tmpDir();
    try {
      const file = join(dir, 'pub.txt');
      writeFileSync(file, `  ${PUBLIC_RAW}\n`);
      assert.equal(resolveLicensePublicKey({ publicKeyFile: file, envValue: EMBEDDED_LICENSE_PUBLIC_KEY }), PUBLIC_RAW);
      assert.equal(resolveLicensePublicKey({ envValue: PUBLIC_RAW }), PUBLIC_RAW);
      assert.equal(resolveLicensePublicKey({ explicit: PUBLIC_RAW, envValue: EMBEDDED_LICENSE_PUBLIC_KEY }), PUBLIC_RAW);
      assert.equal(resolveLicensePublicKey({ publicKeyFile: join(dir, 'missing.txt') }), EMBEDDED_LICENSE_PUBLIC_KEY);
      assert.equal(resolveLicensePublicKey({ explicit: '  ', envValue: '  ' }), EMBEDDED_LICENSE_PUBLIC_KEY);
      assert.equal(resolveRuntimeLicensePublicKey(PUBLIC_RAW), PUBLIC_RAW);
      const prev = process.env['SOVEREIGN_LICENSE_PUBLIC_KEY'];
      process.env['SOVEREIGN_LICENSE_PUBLIC_KEY'] = PUBLIC_RAW;
      try {
        assert.equal(resolveRuntimeLicensePublicKey(undefined, undefined, process.env['SOVEREIGN_LICENSE_PUBLIC_KEY']), PUBLIC_RAW);
      } finally {
        if (prev === undefined) delete process.env['SOVEREIGN_LICENSE_PUBLIC_KEY'];
        else process.env['SOVEREIGN_LICENSE_PUBLIC_KEY'] = prev;
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('gates accounting SKUs and rejects other modules', () => {
    assert.equal(skuCoversAccounting('sovereign-accounting'), true);
    assert.equal(skuCoversAccounting('sovereign-suite-firm'), true);
    assert.equal(skuCoversAccounting('sovereign-payroll'), false);
    assert.equal(readVerifiedProductSku(makeKey(BASE)), 'sovereign-accounting');
    assert.equal(readVerifiedProductSku('not-a-key'), null);
    assert.equal(licenseSkuEntitlesAccounting(makeKey(BASE)), true);
    assert.equal(licenseSkuEntitlesAccounting(makeKey({ ...BASE, productSku: 'sovereign-payroll' })), false);
    assert.equal(skuCoversAccounting('accounting'), true);
    const emptySku = makeKey({ ...BASE, productSku: '  ' });
    assert.equal(readVerifiedProductSku(emptySku), null);
    const arrayPayload = `SOV1.${Buffer.from('[]', 'utf8').toString('base64url')}.sig`;
    assert.equal(readVerifiedProductSku(arrayPayload), null);
    const badJson = `SOV1.${Buffer.from('{', 'utf8').toString('base64url')}.sig`;
    assert.equal(readVerifiedProductSku(badJson), null);
  });
});

describe('license activate/status/deactivate with ephemeral keys', () => {
  it('activates, reports status, falls back after expiry, and deactivates', () => {
    const dir = tmpDir();
    try {
      const key = makeKey(BASE);
      const activated = activateLicenseKey(dir, key, PUBLIC_RAW);
      assert.equal(activated.tier, 'standard');
      const active = getActiveLicenseStatus(dir, PUBLIC_RAW, '2026-12-26');
      assert.equal(active.status, 'active');
      const lapsed = getActiveLicenseStatus(dir, PUBLIC_RAW, '2027-02-01');
      assert.equal(lapsed.status, 'perpetual-fallback');
      const perpetual = makeKey({
        licenseId: BASE.licenseId,
        productSku: BASE.productSku,
        tier: BASE.tier,
        email: BASE.email,
        issuedAt: BASE.issuedAt,
        expiresAt: null,
        license_type: 'perpetual_snapshot',
        snapshot_branch: BASE.snapshot_branch,
      });
      activateLicenseKey(dir, perpetual, PUBLIC_RAW);
      assert.equal(getActiveLicenseStatus(dir, PUBLIC_RAW, '2030-01-01').status, 'active');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('rejects tampered keys and wrong-module keys fail-closed', () => {
    const dir = tmpDir();
    try {
      const key = makeKey(BASE);
      activateLicenseKey(dir, key, PUBLIC_RAW);
      const tampered = `${key.slice(0, -4)}AAAA`;
      assert.throws(() => activateLicenseKey(dir, tampered, PUBLIC_RAW));
      const wrong = makeKey({ ...BASE, productSku: 'sovereign-payroll' });
      assert.throws(() => activateLicenseKey(dir, wrong, PUBLIC_RAW), /sku_not_entitled/);
      writeFileSync(join(dir, 'license-activation.json'), JSON.stringify({ licenseKey: tampered, activatedAt: '2026-01-01T00:00:00.000Z' }));
      assert.equal(getActiveLicenseStatus(dir, PUBLIC_RAW).status, 'tampered');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('license CLI and CSRF-protected UI', () => {
  it('runs zero-config CLI status/activate/deactivate with an override public key', async () => {
    const dir = tmpDir();
    const pub = join(dir, 'pub.txt');
    writeFileSync(pub, PUBLIC_RAW);
    try {
      const status = capture();
      assert.equal(await main(['license', 'status', '--data-dir', dir, '--json'], status.io), 0);
      assert.equal((JSON.parse(status.out.join('\n')) as { status: string }).status, 'community');
      const textStatus = capture();
      assert.equal(await main(['license', 'status', '--dir', dir], textStatus.io), 0);
      assert.match(textStatus.out.join('\n'), /status: community/);
      const key = makeKey(BASE);
      const activated = capture();
      assert.equal(await main(['license', 'activate', '--key', key, '--data-dir', dir, '--public-key-file', pub, '--json'], activated.io), 0);
      const body = activated.out.join('\n');
      assert.equal(body.includes(key), false);
      assert.equal(body.includes('buyer@example.com'), false);
      assert.match(body, /"status": "active"/);
      const keyFile = join(dir, 'key.txt');
      writeFileSync(keyFile, key);
      const viaFile = capture();
      assert.equal(await main(['license', 'activate', '--key-file', keyFile, '--data-dir', dir, '--public-key-file', pub, '--json'], viaFile.io), 0);
      const deactivated = capture();
      assert.equal(await main(['license', 'deactivate', '--data-dir', dir, '--json'], deactivated.io), 0);
      assert.equal((JSON.parse(deactivated.out.join('\n')) as { status: string }).status, 'community');
      const positional = capture();
      assert.equal(await main(['license', 'activate', key, '--data-dir', dir, '--public-key-file', pub], positional.io), 0);
      assert.match(positional.out.join('\n'), /status: active/);
      const missing = capture();
      assert.equal(await main(['license', 'activate', '--data-dir', dir], missing.io), 2);
      const unknown = capture();
      assert.equal(await main(['license', 'renew', '--data-dir', dir], unknown.io), 2);
      const cleared = capture();
      assert.equal(await main(['license', 'deactivate', '--data-dir', dir, '--json'], cleared.io), 0);
      const zero = capture();
      assert.equal(await main(['license', '--data-dir', dir, '--json'], zero.io), 0);
      assert.equal((JSON.parse(zero.out.join('\n')) as { status: string }).status, 'community');
      const wrongKey = capture();
      assert.equal(await main(['license', 'activate', '--key', key, '--data-dir', dir, '--json'], wrongKey.io), 1);
      const emptyFile = join(dir, 'empty-key.txt');
      writeFileSync(emptyFile, '');
      const empty = capture();
      assert.equal(await main(['license', 'activate', '--key-file', emptyFile, '--data-dir', dir], empty.io), 2);
      const asOf = capture();
      assert.equal(await main(['license', 'status', '--data-dir', dir, '--as-of', '2026-12-26', '--json'], asOf.io), 0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('defaults sa ui to the embedded key and enforces CSRF on license mutations', async () => {
    const dir = tmpDir();
    const prev = process.env['SOVEREIGN_LICENSE_PUBLIC_KEY'];
    delete process.env['SOVEREIGN_LICENSE_PUBLIC_KEY'];
    const ui = await startSaUiServer({ dir, dataDir: dir, port: 0 });
    try {
      assert.equal(ui.session.licensePublicKey, EMBEDDED_LICENSE_PUBLIC_KEY);
      const status = await fetch(`${ui.url}/api/license/status`);
      assert.equal(status.status, 200);
      const page = await fetch(`${ui.url}/license`);
      assert.equal(page.status, 200);
      const noCsrf = await fetch(`${ui.url}/api/license/activate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ licenseKey: 'SOV1.bad.sig' }),
      });
      assert.equal(noCsrf.status, 403);
      const noCsrfDeact = await fetch(`${ui.url}/api/license/deactivate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      assert.equal(noCsrfDeact.status, 403);
      const override = await startSaUiServer({ dir, dataDir: dir, port: 0, licensePublicKey: PUBLIC_RAW });
      try {
        const key = makeKey(BASE);
        const act = await fetch(`${override.url}/api/license/activate`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Sovereign-CSRF': override.csrfToken },
          body: JSON.stringify({ licenseKey: key }),
        });
        assert.equal(act.status, 200);
        const st = await fetch(`${override.url}/api/license/status`);
        assert.equal(((await st.json()) as { license: { status: string } }).license.status, 'active');
        const deact = await fetch(`${override.url}/api/license/deactivate`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Sovereign-CSRF': override.csrfToken },
          body: JSON.stringify({}),
        });
        assert.equal(deact.status, 200);
      } finally {
        await override.close();
      }
    } finally {
      await ui.close();
      if (prev === undefined) delete process.env['SOVEREIGN_LICENSE_PUBLIC_KEY'];
      else process.env['SOVEREIGN_LICENSE_PUBLIC_KEY'] = prev;
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
