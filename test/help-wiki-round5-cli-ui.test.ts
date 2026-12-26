import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { main, type Io } from '../src/cli/main.ts';
import { getHelpArticle, listHelpArticles, searchHelpWiki } from '../src/help-wiki/index.ts';
import { startSaUiServer } from '../src/ui/server.ts';

function captureIo(): { io: Io; stdout: string[]; stderr: string[] } {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const io: Io = {
    out: (t) => { stdout.push(t); },
    err: (t) => { stderr.push(t); },
    interactive: false,
    prompt: () => Promise.resolve(''),
  };
  return { io, stdout, stderr };
}

describe('Isolated Offline Help Wiki + Round 5 CLI & HTTP UI Integration', () => {
  it('provides 10 isolated plain-English guides with accounting synonym BM25 search', () => {
    const all = listHelpArticles();
    assert.equal(all.length, 10);
    assert.ok(listHelpArticles('ai-privacy').length >= 2);
    assert.equal(getHelpArticle('HW-05')?.slug, 'cryptographic-preparer-signoff-key-rotation');
    assert.equal(getHelpArticle('nonexistent'), null);

    // Synonym expansion tests
    const deletedHits = searchHelpWiki('deleted file');
    assert.equal(deletedHits.isolated, true);
    assert.equal(deletedHits.hits[0]?.article.id, 'HW-03');

    const signHits = searchHelpWiki('2fa sign');
    assert.equal(signHits.hits[0]?.article.id, 'HW-05');

    const kidsHits = searchHelpWiki('kids dependent');
    assert.equal(kidsHits.hits[0]?.article.id, 'HW-04');

    const backupHits = searchHelpWiki('ransomware backup');
    assert.equal(backupHits.hits[0]?.article.id, 'HW-02');

    const qboHits = searchHelpWiki('quickbooks');
    assert.ok(qboHits.hits.length > 0);

    // Empty & isolation check (cannot leak client secrets)
    assert.equal(searchHelpWiki('').hits.length, 0);
    assert.equal(searchHelpWiki('xyzzy-client-private-memo-token').hits.length, 0);
  });

  it('runs Round 5 CLI subcommands (sa sign, sa onboarding, sa help-wiki)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'sa-r5-cli-'));
    const archiveDir = join(dir, 'archive');
    mkdirSync(join(archiveDir, '1001-Acme'), { recursive: true });
    try {
      // 1. sa sign keygen -> record -> rotate -> verify
      const keyPath = join(dir, 'keys', 'jane.key.json');
      const io1 = captureIo();
      assert.equal(await main(['sign', 'keygen', '--dir', dir, '--as', 'jane', '--name', 'Jane CPA', '--passphrase', 'strong-passphrase-1', '--out', keyPath, '--json'], io1.io), 0);
      const keyData = JSON.parse(io1.stdout.join('')) as { key: { keyId: string } };

      const io2 = captureIo();
      assert.equal(await main(['sign', 'record', '--dir', dir, '--key', keyPath, '--passphrase', 'strong-passphrase-1', '--milestone', 'period_close', '--client', 'c-1001', '--target', '2026-Q4', '--json'], io2.io), 0);

      const io3 = captureIo();
      assert.equal(await main(['sign', 'rotate', '--dir', dir, '--previous-key', keyData.key.keyId, '--as', 'jane', '--passphrase', 'strong-passphrase-2', '--reason', 'routine rotation', '--json'], io3.io), 0);

      const io4 = captureIo();
      assert.equal(await main(['sign', 'verify', '--dir', dir, '--json'], io4.io), 0);
      const verifyData = JSON.parse(io4.stdout.join('')) as { verification: { valid: boolean; recordCount: number; keyCount: number } };
      assert.equal(verifyData.verification.valid, true);
      assert.equal(verifyData.verification.recordCount, 1);
      assert.equal(verifyData.verification.keyCount, 2);

      // 2. sa onboarding init -> status -> map-archive -> consent -> check-ai-access
      const io5 = captureIo();
      assert.equal(await main(['onboarding', 'init', '--dir', dir, '--preset', 'cpa_firm', '--ack-7216', '--json'], io5.io), 0);

      const io6 = captureIo();
      assert.equal(await main(['onboarding', 'status', '--dir', dir, '--json'], io6.io), 0);

      const io7 = captureIo();
      assert.equal(await main(['onboarding', 'map-archive', archiveDir, '--dir', dir, '--json'], io7.io), 0);

      // Blocked cloud AI before consent (exit code 1)
      const io8 = captureIo();
      assert.equal(await main(['onboarding', 'check-ai-access', '--dir', dir, '--client', 'c-1001', '--provider', 'openai', '--json'], io8.io), 1);

      // Grant consent -> allowed (exit code 0)
      const io9 = captureIo();
      assert.equal(await main(['onboarding', 'consent', '--dir', dir, '--client', 'c-1001', '--provider', 'openai', '--as', 'owner', '--json'], io9.io), 0);

      const io10 = captureIo();
      assert.equal(await main(['onboarding', 'check-ai-access', '--dir', dir, '--client', 'c-1001', '--provider', 'openai', '--json'], io10.io), 0);

      // 3. sa help-wiki list|read|search
      const io11 = captureIo();
      assert.equal(await main(['help-wiki', 'list', '--json'], io11.io), 0);
      const io12 = captureIo();
      assert.equal(await main(['help-wiki', 'read', 'HW-07', '--json'], io12.io), 0);
      const io13 = captureIo();
      assert.equal(await main(['help-wiki', 'search', 'deleted', 'file', '--json'], io13.io), 0);

      // Plain-text output mode + error/revoke/ack branches for CLI coverage
      const t1 = captureIo();
      assert.equal(await main(['sign', 'keygen', '--dir', dir, '--as', 'bob', '--passphrase', 'bob-passphrase-1234', '--ptin', 'P11223344'], t1.io), 0);
      const bobKey = join(dir, 'keys', 'bob.key.json');
      const t2 = captureIo();
      assert.equal(await main(['sign', 'record', '--dir', dir, '--key', bobKey, '--passphrase', 'bob-passphrase-1234', '--milestone', 'payroll_release', '--client', 'c-2', '--period', '2026-Q4'], t2.io), 0);
      const tBadMs = captureIo();
      assert.equal(await main(['sign', 'record', '--dir', dir, '--key', bobKey, '--passphrase', 'bob-passphrase-1234', '--milestone', 'bad_ms', '--client', 'c-2'], tBadMs.io), 2);
      const t3 = captureIo();
      assert.equal(await main(['sign', 'verify', '--dir', dir], t3.io), 0);
      assert.ok(t3.stdout.join('').includes('OK:'));

      const t4 = captureIo();
      assert.equal(await main(['onboarding', 'init', '--dir', dir, '--preset', 'small_business', '--backup-dir', join(dir, 'bak'), '--signing-key-id', 'kid-1'], t4.io), 0);
      const tBadPreset = captureIo();
      assert.equal(await main(['onboarding', 'init', '--dir', dir, '--preset', 'invalid_p'], tBadPreset.io), 2);
      const t5 = captureIo();
      assert.equal(await main(['onboarding', 'status', '--dir', dir], t5.io), 0);
      const t6 = captureIo();
      assert.equal(await main(['onboarding', 'map-archive', archiveDir, '--dir', dir, '--pattern', '^(\\d{4})'], t6.io), 0);
      const t7 = captureIo();
      assert.equal(await main(['onboarding', 'consent', '--dir', dir, '--ack-7216'], t7.io), 0);
      const t8 = captureIo();
      assert.equal(await main(['onboarding', 'consent', '--dir', dir, '--client', 'c-2', '--provider', 'openrouter', '--downstream', 'openai', '--expires-at', '2027-01-01T00:00:00.000Z', '--note', 'signed'], t8.io), 0);
      const t9 = captureIo();
      assert.equal(await main(['onboarding', 'check-ai-access', '--dir', dir, '--client', 'c-2', '--provider', 'openrouter', '--downstream', 'openai'], t9.io), 0);
      const t10 = captureIo();
      assert.equal(await main(['onboarding', 'consent', '--dir', dir, '--client', 'c-2', '--provider', 'openrouter', '--downstream', 'openai', '--revoke'], t10.io), 0);
      const t11 = captureIo();
      assert.equal(await main(['onboarding', 'check-ai-access', '--dir', dir, '--client', 'c-2', '--provider', 'openrouter', '--downstream', 'openai'], t11.io), 1);

      const t12 = captureIo();
      assert.equal(await main(['help-wiki', 'list'], t12.io), 0);
      const t13 = captureIo();
      assert.equal(await main(['help-wiki', 'read', 'HW-01'], t13.io), 0);
      const t14 = captureIo();
      assert.equal(await main(['help-wiki', 'read', 'missing-slug'], t14.io), 1);
      const t15 = captureIo();
      assert.equal(await main(['help-wiki', 'search', 'ransomware', '--limit', '2'], t15.io), 0);
      const t16 = captureIo();
      assert.equal(await main(['help-wiki', 'search', 'zzzzzznothing'], t16.io), 0);

    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('serves /firm signing card, /onboarding, /help, and all Round 5 loopback HTTP APIs', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'sa-r5-ui-'));
    const srv = await startSaUiServer({ dir, port: 0 });
    const headers = {
      'content-type': 'application/json',
      'x-sovereign-csrf': srv.csrfToken,
      origin: srv.url,
    };
    try {
      // Initialize books so /firm renders full screen
      const setupRes = await fetch(`${srv.url}/api/setup`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ tier: 'firm', name: 'Bayou CPA LLC', ownerHandle: 'owner', ownerName: 'Owner', templateId: 'sole-prop-schedule-c' }),
      });
      assert.equal(setupRes.status, 201);

      // Verify HTML screens
      for (const [route, marker] of [
        ['/firm', 'data-testid="preparer-signoff-card"'],
        ['/onboarding', 'data-testid="onboarding-screen"'],
        ['/help', 'data-testid="help-wiki-screen"'],
      ] as const) {
        const res = await fetch(`${srv.url}${route}`);
        assert.equal(res.status, 200);
        const html = await res.text();
        assert.ok(html.includes(marker), `missing ${marker} on ${route}`);
      }

      // Signing APIs
      const kg = await fetch(`${srv.url}/api/signing/keygen`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ preparerId: 'owner', preparerName: 'Owner CPA', passphrase: 'passphrase-ui-1234' }),
      });
      assert.equal(kg.status, 200);
      const kgJson = (await kg.json()) as { key: { keyId: string } };

      const rec = await fetch(`${srv.url}/api/signing/record`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ preparerId: 'owner', passphrase: 'passphrase-ui-1234', milestoneType: 'bank_reconciliation', clientId: 'c-1', targetLabel: 'Jan Recon' }),
      });
      assert.equal(rec.status, 200);

      const rot = await fetch(`${srv.url}/api/signing/rotate`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ previousKeyId: kgJson.key.keyId, preparerId: 'owner', newPassphrase: 'passphrase-ui-5678', reason: 'test rotation' }),
      });
      assert.equal(rot.status, 200);

      const ver = await fetch(`${srv.url}/api/signing/verify`);
      assert.equal(ver.status, 200);
      const verJson = (await ver.json()) as { verification: { valid: boolean } };
      assert.equal(verJson.verification.valid, true);

      const stat = await fetch(`${srv.url}/api/signing/status`);
      assert.equal(stat.status, 200);

      // Onboarding + §7216 Gate APIs
      const onbInit = await fetch(`${srv.url}/api/onboarding/init`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ presetId: 'cpa_firm', acknowledge7216: true }),
      });
      assert.equal(onbInit.status, 200);

      const blocked = await fetch(`${srv.url}/api/onboarding/check-ai-access`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ clientUuid: 'c-1', provider: 'anthropic' }),
      });
      assert.equal(blocked.status, 403);

      const grant = await fetch(`${srv.url}/api/onboarding/consent`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ clientUuid: 'c-1', provider: 'anthropic', grantedBy: 'owner' }),
      });
      assert.equal(grant.status, 200);

      const allowed = await fetch(`${srv.url}/api/onboarding/check-ai-access`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ clientUuid: 'c-1', provider: 'anthropic' }),
      });
      assert.equal(allowed.status, 200);

      const revoke = await fetch(`${srv.url}/api/onboarding/consent/revoke`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ clientUuid: 'c-1', provider: 'anthropic' }),
      });
      assert.equal(revoke.status, 200);

      // Help Wiki APIs
      const hList = await fetch(`${srv.url}/api/help-wiki/list`);
      assert.equal(hList.status, 200);
      const hSearch = await fetch(`${srv.url}/api/help-wiki/search?q=deleted+file&limit=3`);
      assert.equal(hSearch.status, 200);
      const hSearchJson = (await hSearch.json()) as { isolated: boolean; hits: { article: { id: string } }[] };
      assert.equal(hSearchJson.isolated, true);
      assert.equal(hSearchJson.hits[0]?.article.id, 'HW-03');

      const hArt = await fetch(`${srv.url}/api/help-wiki/article?slug=HW-05`);
      assert.equal(hArt.status, 200);

      // Cover remaining API routes and 400/404 error paths
      const badMilestone = await fetch(`${srv.url}/api/signing/record`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ milestoneType: 'invalid_ms', passphrase: 'passphrase-ui-1234' }),
      });
      assert.equal(badMilestone.status, 400);

      const badKeygen = await fetch(`${srv.url}/api/signing/keygen`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ preparerId: 'x', passphrase: 'short' }),
      });
      assert.equal(badKeygen.status, 400);

      const badRotate = await fetch(`${srv.url}/api/signing/rotate`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ previousKeyId: 'nonexistent', newPassphrase: 'passphrase-ui-9999' }),
      });
      assert.equal(badRotate.status, 400);

      const postVer = await fetch(`${srv.url}/api/signing/verify`, { method: 'POST', headers, body: '{}' });
      assert.equal(postVer.status, 200);

      const onbStatus = await fetch(`${srv.url}/api/onboarding/status`);
      assert.equal(onbStatus.status, 200);

      const badPreset = await fetch(`${srv.url}/api/onboarding/init`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ presetId: 'not_a_preset' }),
      });
      assert.equal(badPreset.status, 400);

      const ackRes = await fetch(`${srv.url}/api/onboarding/acknowledge-7216`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ acknowledgedBy: 'Owner CPA' }),
      });
      assert.equal(ackRes.status, 200);

      const archiveDir = join(dir, 'ui-archive');
      mkdirSync(join(archiveDir, '2026-Client'), { recursive: true });
      const mapRes = await fetch(`${srv.url}/api/onboarding/map-archive`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ archiveRootDir: archiveDir }),
      });
      assert.equal(mapRes.status, 200);

      const badMap = await fetch(`${srv.url}/api/onboarding/map-archive`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ archiveRootDir: join(dir, 'does-not-exist') }),
      });
      assert.equal(badMap.status, 400);

      const badConsent = await fetch(`${srv.url}/api/onboarding/consent`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ clientUuid: 'c-1', provider: 'openrouter', downstreamProvider: '*' }),
      });
      assert.equal(badConsent.status, 400);

      const badRevoke = await fetch(`${srv.url}/api/onboarding/consent/revoke`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ clientUuid: 'c-missing', provider: 'openai' }),
      });
      assert.equal(badRevoke.status, 400);

      const missingArt = await fetch(`${srv.url}/api/help-wiki/article?slug=does-not-exist`);
      assert.equal(missingArt.status, 404);

      // Re-render /firm and /onboarding now that records & consents exist
      const firmAfter = await fetch(`${srv.url}/firm`);
      assert.equal(firmAfter.status, 200);
      const onbAfter = await fetch(`${srv.url}/onboarding`);
      assert.equal(onbAfter.status, 200);

      // Invalid JSON body branches across Round 5 POST routes
      for (const ep of ['/api/signing/keygen', '/api/signing/rotate', '/api/signing/record', '/api/onboarding/init', '/api/onboarding/acknowledge-7216', '/api/onboarding/map-archive', '/api/onboarding/consent', '/api/onboarding/consent/revoke', '/api/onboarding/check-ai-access']) {
        const badJson = await fetch(`${srv.url}${ep}`, { method: 'POST', headers, body: '{bad-json' });
        assert.equal(badJson.status, 400);
      }

      // Optional fields on init, consent, keygen
      const optInit = await fetch(`${srv.url}/api/onboarding/init`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ presetId: 'bookkeeping_firm', backupDir: join(dir, 'bak2'), signingKeyId: 'k-99', signingKeySkipped: true }),
      });
      assert.equal(optInit.status, 200);

      const optConsent = await fetch(`${srv.url}/api/onboarding/consent`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ clientUuid: 'c-99', clientLabel: 'Acme', provider: 'openrouter', downstreamProvider: 'openai', grantedBy: 'owner', expiresAt: '2028-01-01T00:00:00.000Z', note: 'written' }),
      });
      assert.equal(optConsent.status, 200);

      // Render /firm with an invalid chain to verify danger badge branch on signing-card.ts
      const badLedgerPath = join(dir, 'signoff-ledger.json');
      writeFileSync(badLedgerPath, JSON.stringify({ schema: 'sovereign.signoff-ledger.v1', keys: [], records: [{ schema: 'sovereign.signoff-record.v1', recordId: 'r1', prevHash: '0'.repeat(64), milestoneType: 'period_close', targetSha256: 'a'.repeat(64), preparerId: 'p', preparerName: 'P', publicKeyPem: '', keyId: 'k', signedAt: '2026-01-01T00:00:00.000Z', signatureBase64: '', recordHash: 'b'.repeat(64) }] }));
      const firmInvalid = await fetch(`${srv.url}/firm`);
      assert.equal(firmInvalid.status, 200);
      assert.ok((await firmInvalid.text()).includes('Chain Invalid'));

      const optKeygen = await fetch(`${srv.url}/api/signing/keygen`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ preparerId: 'cpa2', preparerName: 'CPA Two', passphrase: 'passphrase-two-9999', ptin: 'P55667788' }),
      });
      assert.equal(optKeygen.status, 200);

    } finally {
      await srv.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
