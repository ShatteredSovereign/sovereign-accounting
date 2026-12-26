import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign, type KeyObject } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  isIsoDate,
  isVersionEntitled,
  loadLicensePublicKey,
  verifyLicenseEntitlement,
  type VersionEntitlement,
} from '../src/support/licensing.ts';
import {
  buildSupportMailto,
  describeOsPlatform,
  formatSupportInfoJson,
  formatSupportInfoText,
  getSupportInfo,
  readLicenseKeyFile,
} from '../src/support/support-info.ts';
import { injectSupportInfoPanel, renderSupportInfoPanel } from '../src/ui/support-info-panel.ts';
import { isSupportInfoRequest, renderSupportInfoCommand } from '../src/cli/support-info-cli.ts';

const pair = generateKeyPairSync('ed25519');
const PUBLIC_RAW = String(pair.publicKey.export({ format: 'jwk' }).x);
const other = generateKeyPairSync('ed25519');

function b64u(s: string | Buffer): string {
  return Buffer.from(s).toString('base64url');
}

function makeKey(payload: Record<string, unknown>, privateKey: KeyObject = pair.privateKey, prefix = 'SOV1'): string {
  const body = `${prefix}.${b64u(JSON.stringify(payload))}`;
  return `${body}.${sign(null, Buffer.from(body, 'ascii'), privateKey).toString('base64url')}`;
}

const LEGACY = {
  licenseId: 'lic_123',
  accountEmail: 'jane.doe@example.com',
  productSku: 'sovereign-payroll',
  tier: 'solo',
  seats: 1,
  issuedAt: 1_790_000_000,
  expiresAt: null,
  kind: 'paid',
  note: 'EIN 12-3456789 SSN 123-45-6789', // data-guard: allow (synthetic PII-redaction fixture)
};

const PII_MARKERS = ['jane.doe', 'example.com', '12-3456789', '123-45-6789', 'lic_123']; // data-guard: allow (synthetic PII-redaction fixture)

describe('licensing: signed Ed25519 entitlement parsing', () => {
  it('verifies a legacy perpetual key and maps expiresAt null to perpetual_snapshot', () => {
    const r = verifyLicenseEntitlement(makeKey(LEGACY), PUBLIC_RAW);
    assert.equal(r.ok, true);
    if (!r.ok) return;
    assert.deepEqual(r.entitlement, {
      license_type: 'perpetual_snapshot',
      entitled_through: null,
      snapshot_branch: null,
      tier: 'standard',
    });
  });

  it('maps a legacy expiring key to subscription with entitled_through from expiresAt', () => {
    const r = verifyLicenseEntitlement(makeKey({ ...LEGACY, expiresAt: 1_798_761_600, tier: 'multi-preparer' }), PUBLIC_RAW);
    assert.equal(r.ok, true);
    if (!r.ok) return;
    assert.equal(r.entitlement.license_type, 'subscription');
    assert.equal(r.entitlement.entitled_through, '2027-01-01');
    assert.equal(r.entitlement.tier, 'full_practice');
  });

  it('reads explicit license_type, entitled_through, snapshot_branch and critical_patches', () => {
    const key = makeKey({
      ...LEGACY,
      tier: 'complex',
      license_type: 'perpetual_snapshot',
      entitled_through: '2026-12-26',
      snapshot_branch: '0.1',
      critical_patches: ['0.1.3', 42, 'bad'],
    });
    const r = verifyLicenseEntitlement(key, PUBLIC_RAW);
    assert.equal(r.ok, true);
    if (!r.ok) return;
    assert.deepEqual(r.entitlement, {
      license_type: 'perpetual_snapshot',
      entitled_through: '2026-12-26',
      snapshot_branch: '0.1',
      tier: 'complex',
      critical_patches: ['0.1.3'],
    });
  });

  it('never returns the account email, license id or note', () => {
    const r = verifyLicenseEntitlement(makeKey({ ...LEGACY, license_type: 'subscription', entitled_through: '2027-06-30' }), PUBLIC_RAW);
    const text = JSON.stringify(r);
    for (const m of PII_MARKERS) assert.equal(text.includes(m), false, m);
  });

  it('rejects tampered payloads, foreign signatures and malformed keys', () => {
    const key = makeKey(LEGACY);
    const [p, payload, sig] = key.split('.') as [string, string, string];
    const forged = `${p}.${b64u(JSON.stringify({ ...LEGACY, tier: 'complex' }))}.${sig}`;
    assert.deepEqual(verifyLicenseEntitlement(forged, PUBLIC_RAW), { ok: false, reason: 'bad_signature' });
    assert.deepEqual(verifyLicenseEntitlement(makeKey(LEGACY, other.privateKey), PUBLIC_RAW), { ok: false, reason: 'bad_signature' });
    assert.deepEqual(verifyLicenseEntitlement(`SOV2.${payload}.${sig}`, PUBLIC_RAW), { ok: false, reason: 'malformed' });
    assert.deepEqual(verifyLicenseEntitlement(`${p}.${payload}`, PUBLIC_RAW), { ok: false, reason: 'malformed' });
    assert.deepEqual(verifyLicenseEntitlement(`${p}.${payload}!.${sig}`, PUBLIC_RAW), { ok: false, reason: 'malformed' });
    assert.deepEqual(verifyLicenseEntitlement(`${p}.${payload}.${sig.slice(0, 10)}`, PUBLIC_RAW), { ok: false, reason: 'malformed' });
    assert.deepEqual(verifyLicenseEntitlement('A'.repeat(5000), PUBLIC_RAW), { ok: false, reason: 'malformed' });
    assert.deepEqual(verifyLicenseEntitlement(key, 'not-a-key'), { ok: false, reason: 'bad_public_key' });
  });

  it('rejects signed payloads with invalid entitlement fields or shapes', () => {
    const bad: Record<string, unknown>[] = [
      { ...LEGACY, license_type: 'trial' },
      { ...LEGACY, entitled_through: '2026-02-30' },
      { ...LEGACY, entitled_through: '12/26/2026' },
      { ...LEGACY, snapshot_branch: '0.1.2' },
      { ...LEGACY, snapshot_branch: 1 },
      { ...LEGACY, expiresAt: -5 },
      { ...LEGACY, tier: 7 },
    ];
    for (const payload of bad) {
      assert.deepEqual(verifyLicenseEntitlement(makeKey(payload), PUBLIC_RAW), { ok: false, reason: 'invalid_payload' });
    }
    const body = `SOV1.${b64u('[1,2,3]')}`;
    const arrKey = `${body}.${sign(null, Buffer.from(body, 'ascii'), pair.privateKey).toString('base64url')}`;
    assert.deepEqual(verifyLicenseEntitlement(arrKey, PUBLIC_RAW), { ok: false, reason: 'invalid_payload' });
    const badJson = `SOV1.${b64u('{nope')}`;
    const bj = `${badJson}.${sign(null, Buffer.from(badJson, 'ascii'), pair.privateKey).toString('base64url')}`;
    assert.deepEqual(verifyLicenseEntitlement(bj, PUBLIC_RAW), { ok: false, reason: 'invalid_payload' });
  });

  it('loads PEM and KeyObject public keys and rejects non-Ed25519 keys', () => {
    const pem = pair.publicKey.export({ format: 'pem', type: 'spki' }).toString();
    assert.notEqual(loadLicensePublicKey(pem), null);
    assert.notEqual(loadLicensePublicKey(pair.publicKey), null);
    assert.equal(loadLicensePublicKey(pair.privateKey), null);
    const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 });
    assert.equal(loadLicensePublicKey(rsa.publicKey), null);
    assert.equal(loadLicensePublicKey(rsa.publicKey.export({ format: 'pem', type: 'spki' }).toString()), null);
    const spki = pair.publicKey.export({ format: 'der', type: 'spki' }).toString('base64');
    assert.notEqual(loadLicensePublicKey(spki), null);
    assert.equal(verifyLicenseEntitlement(makeKey(LEGACY), pair.publicKey).ok, true);
  });

  it('maps unknown tiers on a valid license to core and accepts null snapshot_branch', () => {
    const r = verifyLicenseEntitlement(makeKey({ ...LEGACY, tier: 'enterprise', snapshot_branch: null }), PUBLIC_RAW);
    assert.equal(r.ok && r.entitlement.tier, 'core');
    const f = verifyLicenseEntitlement(makeKey({ ...LEGACY, tier: 'full-practice' }), PUBLIC_RAW);
    assert.equal(f.ok && f.entitlement.tier, 'full_practice');
  });
});

describe('licensing: isVersionEntitled', () => {
  const perpetual: VersionEntitlement = { license_type: 'perpetual_snapshot', entitled_through: '2026-06-30', snapshot_branch: '0.1' };

  it('allows releases on or before entitled_through, including feature releases', () => {
    assert.equal(isVersionEntitled('2026-06-30', '0.4.0', perpetual), true);
    assert.equal(isVersionEntitled('2025-01-01', '0.1.0', perpetual), true);
  });

  it('allows later critical patches only on the same snapshot branch', () => {
    assert.equal(isVersionEntitled('2026-09-01', '0.1.2', perpetual), true);
    assert.equal(isVersionEntitled('2026-09-01', 'v0.1.2', perpetual), true);
    assert.equal(isVersionEntitled('2026-09-01', '0.1.0', perpetual), false);
    assert.equal(isVersionEntitled('2026-09-01', '0.2.1', perpetual), false);
    assert.equal(isVersionEntitled('2026-09-01', '1.1.1', perpetual), false);
  });

  it('honors an explicit critical_patches list', () => {
    const listed: VersionEntitlement = { ...perpetual, critical_patches: ['0.1.3'] };
    assert.equal(isVersionEntitled('2026-09-01', '0.1.3', listed), true);
    assert.equal(isVersionEntitled('2026-09-01', '0.1.2', listed), false);
  });

  it('treats an unbounded subscription as fully entitled and an unbounded snapshot by branch only', () => {
    const sub: VersionEntitlement = { license_type: 'subscription', entitled_through: null, snapshot_branch: null };
    assert.equal(isVersionEntitled('2030-01-01', '9.0.0', sub), true);
    const snap: VersionEntitlement = { license_type: 'perpetual_snapshot', entitled_through: null, snapshot_branch: '0.1' };
    assert.equal(isVersionEntitled('2030-01-01', '0.1.5', snap), true);
    assert.equal(isVersionEntitled('2030-01-01', '0.2.0', snap), false);
  });

  it('fails closed on malformed dates, versions, and invalid entitled_through', () => {
    assert.equal(isVersionEntitled('2026-13-01', '0.1.0', perpetual), false);
    assert.equal(isVersionEntitled('yesterday', '0.1.0', perpetual), false);
    assert.equal(isVersionEntitled('2026-01-01', 'latest', perpetual), false);
    assert.equal(isVersionEntitled('2026-01-01', '0.1', perpetual), false);
    const broken: VersionEntitlement = { ...perpetual, entitled_through: 'soon' };
    assert.equal(isVersionEntitled('2026-01-01', '0.1.0', broken), false);
    assert.equal(isVersionEntitled('2027-01-01', '0.1.1', { ...perpetual, snapshot_branch: null }), false);
    assert.equal(isIsoDate(20260630), false);
  });
});

describe('support info: zero-PII output', () => {
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { name: string; version: string };

  it('reports package name and exact package.json version with community defaults', () => {
    const info = getSupportInfo({});
    assert.equal(info.app, pkg.name);
    assert.equal(info.version, pkg.version);
    assert.equal(info.entitlementTier, 'free');
    assert.equal(info.licenseType, 'community');
    assert.equal(info.entitledThrough, null);
    assert.equal(info.taxPackVersion, 'n/a');
    assert.match(info.buildSha, /^([0-9a-f]{7,12}|unknown)$/);
    assert.equal(info.osPlatform, `${process.platform} ${process.arch} node ${process.versions.node}`);
    assert.deepEqual(Object.keys(info), ['app', 'version', 'buildSha', 'taxPackVersion', 'entitlementTier', 'licenseType', 'entitledThrough', 'osPlatform']);
  });

  it('is deterministic across repeated calls', () => {
    assert.deepEqual(getSupportInfo({}), getSupportInfo({}));
  });

  it('reflects a verified license and ignores unverifiable or unsigned licenses', () => {
    const key = makeKey({ ...LEGACY, tier: 'complex', license_type: 'subscription', entitled_through: '2027-12-31', snapshot_branch: '0.1' });
    const info = getSupportInfo({ licenseKey: key, publicKey: PUBLIC_RAW, taxPackVersion: '2026.1' });
    assert.equal(info.entitlementTier, 'complex');
    assert.equal(info.licenseType, 'subscription');
    assert.equal(info.entitledThrough, '2027-12-31');
    assert.equal(info.taxPackVersion, '2026.1');
    const wrongKey = getSupportInfo({ licenseKey: key, publicKey: String(other.publicKey.export({ format: 'jwk' }).x) });
    assert.equal(wrongKey.licenseType, 'community');
    const noPub = getSupportInfo({ licenseKey: key });
    assert.equal(noPub.licenseType, 'community');
    const forged = Buffer.from(JSON.stringify({ ...LEGACY, tier: 'complex' })).toString('base64url');
    assert.equal(getSupportInfo({ licenseKey: `SOV1.${forged}.AAAA`, publicKey: PUBLIC_RAW }).entitlementTier, 'free');
  });

  it('adversarial: caller context with usernames, paths, EINs and SSNs never leaks', () => {
    const hostile = {
      username: 'tylersecret',
      hostname: 'falcon-pc',
      dataDir: '/home/tylersecret/clients/acme',
      clientName: 'Acme Seafood LLC',
      ein: '12-3456789', // data-guard: allow (synthetic PII-redaction fixture)
      ssn: '123-45-6789', // data-guard: allow (synthetic PII-redaction fixture)
      licenseKey: makeKey(LEGACY),
      publicKey: PUBLIC_RAW,
    };
    const info = getSupportInfo(hostile);
    const outputs = [JSON.stringify(info), formatSupportInfoText(info), formatSupportInfoJson(info), buildSupportMailto(info), renderSupportInfoPanel(info), renderSupportInfoPanel(info, 'external')];
    const banned = ['tylersecret', 'falcon-pc', '/home/', 'acme', 'Acme', '12-3456789', '123-45-6789', 'jane.doe', 'lic_123', process.cwd()]; // data-guard: allow (synthetic PII-redaction fixture)
    for (const out of outputs) {
      for (const b of banned) assert.equal(out.includes(b), false, `${b} leaked in ${out}`);
    }
    assert.equal(info.licenseType, 'perpetual_snapshot');
  });

  it('adversarial: hostile tax pack versions and build SHAs are replaced, not echoed', () => {
    const info = getSupportInfo({ taxPackVersion: '/home/bob/EIN 12-3456789', buildSha: 'C:\\Users\\bob' }); // data-guard: allow (synthetic PII-redaction fixture)
    assert.equal(info.taxPackVersion, 'n/a');
    assert.match(info.buildSha, /^([0-9a-f]{7,12}|unknown)$/);
    const sha = getSupportInfo({ buildSha: 'ABCDEF1234567890' });
    assert.equal(sha.buildSha, 'abcdef123456');
    assert.equal(getSupportInfo({ taxPackVersion: '2026.1-draft' }).taxPackVersion, '2026.1-draft');
  });

  it('source never touches identity, host, cwd or network APIs', () => {
    for (const f of ['licensing.ts', 'support-info.ts']) {
      const src = readFileSync(new URL(`../src/support/${f}`, import.meta.url), 'utf8');
      for (const banned of ['userInfo', 'hostname(', 'homedir', 'process.cwd', 'node:net', 'node:http', 'fetch(', 'child_process', 'node:os']) {
        assert.equal(src.includes(banned), false, `${f} uses ${banned}`);
      }
    }
  });

  it('formats text, JSON and mailto with only the header', () => {
    const info = getSupportInfo({});
    const text = formatSupportInfoText(info);
    assert.match(text, /^--- Sovereign Support Info \(zero PII\) ---\napp: /);
    assert.match(text, /\nentitledThrough: null\n/);
    assert.deepEqual(JSON.parse(formatSupportInfoJson(info)), info);
    const mailto = buildSupportMailto(info);
    assert.ok(mailto.startsWith('mailto:support@infinitesystems.org?subject='));
    const body = decodeURIComponent(mailto.split('&body=')[1] ?? '');
    assert.equal(body, text);
    assert.equal(describeOsPlatform().includes('/'), false);
  });

  it('reads license files with size bounds and ignores missing files', () => {
    const dir = mkdtempSync(join(tmpdir(), 'sov-support-'));
    const f = join(dir, 'license.txt');
    writeFileSync(f, `  ${makeKey(LEGACY)}\n`);
    assert.equal(readLicenseKeyFile(f), makeKey(LEGACY));
    assert.equal(readLicenseKeyFile(join(dir, 'missing.txt')), undefined);
    const big = join(dir, 'big.txt');
    writeFileSync(big, 'x'.repeat(9000));
    assert.equal(readLicenseKeyFile(big), undefined);
    assert.equal(readLicenseKeyFile(dir), undefined);
  });
});

function fakeRoot(pkg: string | null): string {
  const dir = mkdtempSync(join(tmpdir(), 'sov-support-root-'));
  if (pkg !== null) writeFileSync(join(dir, 'package.json'), pkg);
  return dir;
}

const PKG = JSON.stringify({ name: 'sovereign-fixture', version: '1.2.3' });
const SHA_A = 'a'.repeat(40);
const SHA_B = 'b'.repeat(40);

describe('support info: git build SHA discovery', () => {
  it('reads a loose branch ref', () => {
    const root = fakeRoot(PKG);
    mkdirSync(join(root, '.git', 'refs', 'heads'), { recursive: true });
    writeFileSync(join(root, '.git', 'HEAD'), 'ref: refs/heads/main\n');
    writeFileSync(join(root, '.git', 'refs', 'heads', 'main'), `${SHA_A}\n`);
    const info = getSupportInfo({ packageRoot: root });
    assert.equal(info.buildSha, 'a'.repeat(12));
    assert.equal(info.app, 'sovereign-fixture');
    assert.equal(info.version, '1.2.3');
  });

  it('reads packed refs and detached HEAD', () => {
    const root = fakeRoot(PKG);
    mkdirSync(join(root, '.git'), { recursive: true });
    writeFileSync(join(root, '.git', 'HEAD'), 'ref: refs/heads/main\n');
    writeFileSync(join(root, '.git', 'packed-refs'), `# pack-refs with: peeled\n${SHA_B} refs/heads/main\n^${SHA_A}\n`);
    assert.equal(getSupportInfo({ packageRoot: root }).buildSha, 'b'.repeat(12));
    writeFileSync(join(root, '.git', 'HEAD'), `${SHA_A}\n`);
    assert.equal(getSupportInfo({ packageRoot: root }).buildSha, 'a'.repeat(12));
  });

  it('follows a worktree .git pointer file, absolute or relative', () => {
    const root = fakeRoot(PKG);
    const real = join(root, 'real-git');
    mkdirSync(join(real, 'refs', 'heads'), { recursive: true });
    writeFileSync(join(real, 'HEAD'), 'ref: refs/heads/feature\n');
    writeFileSync(join(real, 'refs', 'heads', 'feature'), `${SHA_B}\n`);
    writeFileSync(join(root, '.git'), `gitdir: ${real}\n`);
    assert.equal(getSupportInfo({ packageRoot: root }).buildSha, 'b'.repeat(12));
    writeFileSync(join(root, '.git'), 'gitdir: real-git\n');
    assert.equal(getSupportInfo({ packageRoot: root }).buildSha, 'b'.repeat(12));
  });

  it('returns unknown for missing, malformed, traversal or symlinked git metadata', () => {
    const none = fakeRoot(PKG);
    assert.equal(getSupportInfo({ packageRoot: none }).buildSha, 'unknown');
    const bad = fakeRoot(PKG);
    mkdirSync(join(bad, '.git'), { recursive: true });
    writeFileSync(join(bad, '.git', 'HEAD'), 'ref: refs/../../outside\n');
    assert.equal(getSupportInfo({ packageRoot: bad }).buildSha, 'unknown');
    writeFileSync(join(bad, '.git', 'HEAD'), 'ref: refs/heads/missing\n');
    writeFileSync(join(bad, '.git', 'packed-refs'), 'not-a-sha refs/heads/missing\nzzz refs/heads/other\n');
    assert.equal(getSupportInfo({ packageRoot: bad }).buildSha, 'unknown');
    writeFileSync(join(bad, '.git', 'HEAD'), 'garbage\n');
    assert.equal(getSupportInfo({ packageRoot: bad }).buildSha, 'unknown');
    const linked = fakeRoot(PKG);
    const target = join(linked, 'head-target');
    writeFileSync(target, `${SHA_A}\n`);
    mkdirSync(join(linked, '.git'));
    symlinkSync(target, join(linked, '.git', 'HEAD'));
    assert.equal(getSupportInfo({ packageRoot: linked }).buildSha, 'unknown');
    const pointer = fakeRoot(PKG);
    writeFileSync(join(pointer, '.git'), 'not a gitdir pointer\n');
    assert.equal(getSupportInfo({ packageRoot: pointer }).buildSha, 'unknown');
  });

  it('returns unknown app metadata when no sovereign package.json is found or it is malformed', () => {
    const empty = fakeRoot(null);
    const info = getSupportInfo({ packageRoot: empty });
    assert.equal(info.app, 'unknown');
    assert.equal(info.version, 'unknown');
    const malformed = fakeRoot('{not json');
    assert.equal(getSupportInfo({ packageRoot: malformed }).app, 'unknown');
    const wrongShape = fakeRoot(JSON.stringify({ name: 5 }));
    assert.equal(getSupportInfo({ packageRoot: wrongShape }).app, 'unknown');
    const hostileName = fakeRoot(JSON.stringify({ name: 'sovereign-/home/bob', version: 'C:\\Users' }));
    const h = getSupportInfo({ packageRoot: hostileName });
    assert.equal(h.app, 'unknown');
    assert.equal(h.version, 'unknown');
    const nested = fakeRoot(PKG);
    mkdirSync(join(nested, 'dist', 'support'), { recursive: true });
    assert.equal(getSupportInfo({ packageRoot: join(nested, 'dist', 'support') }).app, 'sovereign-fixture');
    const oversized = fakeRoot(PKG + ' '.repeat(300_000));
    assert.equal(getSupportInfo({ packageRoot: oversized }).app, 'unknown');
  });

  it('prefers an explicit valid build SHA over git metadata', () => {
    const root = fakeRoot(PKG);
    assert.equal(getSupportInfo({ packageRoot: root, buildSha: 'ddddddd123' }).buildSha, 'ddddddd123');
    assert.equal(getSupportInfo({ packageRoot: root, buildSha: 'not-a-sha' }).buildSha, 'unknown');
  });
});

describe('support info: CLI and UI', () => {
  it('renders plain text by default and JSON with --json', () => {
    const text = renderSupportInfoCommand([], { taxPackVersion: '2026.1' });
    assert.match(text, /taxPackVersion: 2026.1/);
    const json = JSON.parse(renderSupportInfoCommand(['--json'], { taxPackVersion: '2026.1' })) as { app: string };
    assert.equal(typeof json.app, 'string');
    assert.equal(isSupportInfoRequest(['support-info']), true);
    assert.equal(isSupportInfoRequest(['--support-info']), true);
    assert.equal(isSupportInfoRequest(['status']), false);
  });

  it('CLI --license-file with --public-key-file applies a verified license and never prints paths', () => {
    const dir = mkdtempSync(join(tmpdir(), 'sov-support-cli-'));
    const f = join(dir, 'k.txt');
    const pub = join(dir, 'pub.txt');
    writeFileSync(f, makeKey({ ...LEGACY, tier: 'core' }));
    writeFileSync(pub, PUBLIC_RAW);
    const out = renderSupportInfoCommand(['--license-file', f, '--public-key-file', pub, '--json'], { taxPackVersion: 'n/a' });
    assert.equal((JSON.parse(out) as { entitlementTier: string }).entitlementTier, 'core');
    assert.equal(out.includes(dir), false);
    const noPub = renderSupportInfoCommand(['--license-file', f], { taxPackVersion: 'n/a' });
    assert.match(noPub, /licenseType: community/);
    const dangling = renderSupportInfoCommand(['--license-file'], { taxPackVersion: 'n/a' });
    assert.match(dangling, /licenseType: community/);
    const missing = renderSupportInfoCommand(['--license-file', join(dir, 'nope'), '--public-key-file', pub], { taxPackVersion: 'n/a' });
    assert.match(missing, /licenseType: community/);
  });

  it('UI panel has Copy button and mailto link, escapes content, and injects before </body>', () => {
    const info = getSupportInfo({});
    const panel = renderSupportInfoPanel(info);
    assert.match(panel, /Copy Support Info/);
    assert.match(panel, /mailto:support@infinitesystems\.org/);
    assert.ok(panel.includes('<script>'));
    const external = renderSupportInfoPanel(info, 'external');
    assert.equal(external.includes('<script>') || external.includes('<style>'), false);
    const page = injectSupportInfoPanel('<html><body><p>x</p></body></html>', info);
    assert.ok(page.indexOf('sov-support-info') < page.indexOf('</body>'));
    assert.equal(injectSupportInfoPanel('<p>fragment</p>', info), '<p>fragment</p>');
    const evil = renderSupportInfoPanel({ ...info, app: '<img src=x onerror=alert(1)>' });
    assert.equal(evil.includes('<img'), false);
  });
});

