import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { startSaUiServer } from '../src/ui/server.ts';

async function apiReq(
  url: string,
  method: string,
  csrfToken: string,
  body?: Record<string, unknown>,
): Promise<{ status: number; data: Record<string, unknown> }> {
  const res = await fetch(url, {
    method,
    headers: {
      'x-sovereign-csrf': csrfToken,
      ...(body ? { 'content-type': 'application/json' } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const data = (await res.json()) as Record<string, unknown>;
  return { status: res.status, data };
}

describe('Round 8 Practice UI & API Routes', () => {
  it('serves /practice and completes deadlines, missing docs, Ed25519 e-sign, and encrypted client drop flows', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'sa-practice-ui-'));
    const server = await startSaUiServer({ dir, dataDir: dir, port: 0 });
    try {
      const pageRes = await fetch(`${server.url}/practice`);
      assert.equal(pageRes.status, 200);
      const html = await pageRes.text();
      assert.ok(html.includes('Practice &amp; Busy Season'));
      assert.ok(html.includes('sov-practice-deadlines'));
      assert.ok(html.includes('sov-practice-esign'));
      assert.ok(html.includes('sov-practice-drop'));

      // 1. Deadlines + Extension + Missing Docs
      const dlPost = await apiReq(`${server.url}/api/practice/deadlines`, 'POST', server.csrfToken, {
        clientId: 'default',
        clientName: 'Bayou Craft LLC',
        taxYear: 2025,
        entityType: 'form_1120s',
        stateCode: 'LA',
        stateDueDate: '2026-05-15',
      });
      assert.equal(dlPost.status, 201);
      const dl = dlPost.data['deadline'] as { deadlineId: string; status: string };
      assert.equal(dl.status, 'not-started');

      const dlGet = await apiReq(`${server.url}/api/practice/deadlines`, 'GET', server.csrfToken);
      assert.equal(dlGet.status, 200);
      assert.equal((dlGet.data['deadlines'] as unknown[]).length, 1);

      const dlStatus = await apiReq(`${server.url}/api/practice/deadlines/status`, 'POST', server.csrfToken, {
        deadlineId: dl.deadlineId,
        status: 'extended',
        extensionFiledDate: '2026-03-10',
        extensionConfirmationRef: 'IRS-7004-777',
      });
      assert.equal(dlStatus.status, 200);

      const mdocAdd = await apiReq(`${server.url}/api/practice/deadlines/missing-doc`, 'POST', server.csrfToken, {
        deadlineId: dl.deadlineId,
        item: '2025 Form K-1',
        notes: 'Requested via email',
      });
      assert.equal(mdocAdd.status, 201);
      const addedDocs = (mdocAdd.data['deadline'] as { missingDocs: { docId: string }[] }).missingDocs;
      const docId = addedDocs[0]?.docId ?? '';
      assert.ok(docId.length > 0);

      const mdocRec = await apiReq(`${server.url}/api/practice/deadlines/missing-doc/receive`, 'POST', server.csrfToken, {
        deadlineId: dl.deadlineId,
        docId,
        received: true,
      });
      assert.equal(mdocRec.status, 200);

      // Negative validation returns 400 SaError
      const badEntity = await apiReq(`${server.url}/api/practice/deadlines`, 'POST', server.csrfToken, { entityType: 'invalid' });
      assert.equal(badEntity.status, 400);
      const badStatus = await apiReq(`${server.url}/api/practice/deadlines/status`, 'POST', server.csrfToken, { deadlineId: dl.deadlineId, status: 'bogus' });
      assert.equal(badStatus.status, 400);

      // 2. Portable Ed25519 E-Sign + Verify
      const esignPost = await apiReq(`${server.url}/api/practice/esign/sign`, 'POST', server.csrfToken, {
        clientId: 'default',
        taxYear: 2025,
        documentKind: 'form_8879',
        documentTitle: 'TY 2025 Form 8879',
        documentBody: 'Authorized e-file PIN.',
        signerName: 'Tyler Tolbert',
        signerRole: 'taxpayer',
        consentChecked: true,
      });
      assert.equal(esignPost.status, 201);
      const env = esignPost.data['envelope'] as { envelopeId: string };

      const esignGet = await apiReq(`${server.url}/api/practice/esign`, 'GET', server.csrfToken);
      assert.equal(esignGet.status, 200);
      assert.equal((esignGet.data['envelopes'] as unknown[]).length, 1);

      const esignVerify = await apiReq(`${server.url}/api/practice/esign/verify`, 'POST', server.csrfToken, {
        envelopeId: env.envelopeId,
      });
      assert.equal(esignVerify.status, 200);
      assert.equal(esignVerify.data['ok'], true);

      const esignMissing = await apiReq(`${server.url}/api/practice/esign/verify`, 'POST', server.csrfToken, {
        envelopeId: 'esig_none',
      });
      assert.equal(esignMissing.status, 404);

      const esignBadKind = await apiReq(`${server.url}/api/practice/esign/sign`, 'POST', server.csrfToken, {
        documentKind: 'invalid',
      });
      assert.equal(esignBadKind.status, 400);

      // 3. Encrypted Client Drop -> Global Intake Tray + Revoke
      const tokPost = await apiReq(`${server.url}/api/intake/client-drop/token`, 'POST', server.csrfToken, {
        clientId: 'default',
        label: 'W-2 Portal',
        expiresInHours: 24,
        maxUses: 2,
      });
      assert.equal(tokPost.status, 201);
      const rawToken = String(tokPost.data['rawToken']);
      const tokenId = (tokPost.data['tokenRecord'] as { tokenId: string }).tokenId;

      const tokGet = await apiReq(`${server.url}/api/intake/client-drop/tokens`, 'GET', server.csrfToken);
      assert.equal(tokGet.status, 200);
      assert.equal((tokGet.data['tokens'] as unknown[]).length, 1);

      const dropSub = await apiReq(`${server.url}/api/intake/client-drop/submit`, 'POST', server.csrfToken, {
        rawToken,
        filename: '2025-W2.txt',
        note: 'Client uploaded W-2',
        contentText: 'Box 1 Wages: $105,000',
      });
      assert.equal(dropSub.status, 201);

      // Verify item landed in Global Intake Tray
      const trayGet = await apiReq(`${server.url}/api/intake/tray`, 'GET', server.csrfToken);
      assert.equal(trayGet.status, 200);
      const trayItems = trayGet.data['items'] as { source: string }[];
      assert.ok(trayItems.some((i) => i.source === 'client_drop'));

      // Revoke token & verify subsequent drop gets 403
      const tokRev = await apiReq(`${server.url}/api/intake/client-drop/revoke`, 'POST', server.csrfToken, { tokenId });
      assert.equal(tokRev.status, 200);
      const dropDenied = await apiReq(`${server.url}/api/intake/client-drop/submit`, 'POST', server.csrfToken, {
        rawToken,
        filename: 'blocked.txt',
        contentText: 'nope',
      });
      assert.equal(dropDenied.status, 403);

      // Additional branch coverage: string numeric fields, missing fields, 404/400 error paths, and re-rendering /practice with data
      const dlStrYear = await apiReq(`${server.url}/api/practice/deadlines`, 'POST', server.csrfToken, {
        taxYear: '2024',
        entityType: 'form_1040',
      });
      assert.equal(dlStrYear.status, 201);
      const dlErr = await apiReq(`${server.url}/api/practice/deadlines`, 'POST', server.csrfToken, {
        taxYear: 1800,
        entityType: 'form_1040',
      });
      assert.equal(dlErr.status, 400);
      const stNotFound = await apiReq(`${server.url}/api/practice/deadlines/status`, 'POST', server.csrfToken, {
        deadlineId: 'dl_missing',
        status: 'filed',
        filedDate: '2026-04-10',
      });
      assert.equal(stNotFound.status, 404);
      const mdocErr = await apiReq(`${server.url}/api/practice/deadlines/missing-doc`, 'POST', server.csrfToken, {
        deadlineId: 'dl_missing',
        item: 'W-2',
        requestedDate: '2026-02-01',
      });
      assert.equal(mdocErr.status, 404);
      const mdocRecErr = await apiReq(`${server.url}/api/practice/deadlines/missing-doc/receive`, 'POST', server.csrfToken, {
        deadlineId: dl.deadlineId,
        docId: 'mdoc_missing',
        received: false,
        notes: 'reopened',
      });
      assert.equal(mdocRecErr.status, 404);
      const esignErr = await apiReq(`${server.url}/api/practice/esign/sign`, 'POST', server.csrfToken, {
        taxYear: '2025',
        documentKind: 'engagement_letter',
        documentTitle: '2025 Engagement',
        documentBody: 'Terms',
        signerName: 'Jane',
        signerRole: 'partner',
        consentChecked: false,
      });
      assert.equal(esignErr.status, 400);
      const tokStrNums = await apiReq(`${server.url}/api/intake/client-drop/token`, 'POST', server.csrfToken, {
        expiresInHours: '48',
        maxUses: '3',
      });
      assert.equal(tokStrNums.status, 201);
      const tokErr = await apiReq(`${server.url}/api/intake/client-drop/token`, 'POST', server.csrfToken, {
        expiresInHours: -5,
      });
      assert.equal(tokErr.status, 400);
      const revNotFound = await apiReq(`${server.url}/api/intake/client-drop/revoke`, 'POST', server.csrfToken, {
        tokenId: 'tok_missing',
      });
      assert.equal(revNotFound.status, 404);
      // Invalid JSON bodies return 400 across all POST routes
      for (const path of [
        '/api/practice/deadlines',
        '/api/practice/deadlines/status',
        '/api/practice/deadlines/missing-doc',
        '/api/practice/deadlines/missing-doc/receive',
        '/api/practice/esign/sign',
        '/api/practice/esign/verify',
        '/api/intake/client-drop/token',
        '/api/intake/client-drop/revoke',
        '/api/intake/client-drop/submit',
      ]) {
        const badRes = await fetch(`${server.url}${path}`, {
          method: 'POST',
          headers: { 'x-sovereign-csrf': server.csrfToken, 'content-type': 'application/json' },
          body: '{invalid-json',
        });
        assert.equal(badRes.status, 400);
      }
      // Cover 403 ACL denial through HTTP API on partner_only client for a preparer seat
      const aclSet = await apiReq(`${server.url}/api/acl/policy`, 'POST', server.csrfToken, {
        clientId: 'vip-locked',
        tier: 'partner_only',
        assignedSeatIds: [],
      });
      assert.equal(aclSet.status, 200);
      server.session.contextBus.update({ activeSeatId: 'seat_prep', activeSeatName: 'Prep', activeSeatRole: 'preparer' });
      const dl403 = await apiReq(`${server.url}/api/practice/deadlines`, 'POST', server.csrfToken, {
        clientId: 'vip-locked', taxYear: 'bad', entityType: 'form_1040',
      });
      assert.equal(dl403.status, 403);
      const tok403 = await apiReq(`${server.url}/api/intake/client-drop/token`, 'POST', server.csrfToken, {
        clientId: 'vip-locked', expiresInHours: 'notnum', maxUses: 1,
      });
      assert.equal(tok403.status, 403);
      server.session.contextBus.update({ activeSeatId: 'owner', activeSeatName: 'Owner', activeSeatRole: 'owner' });
      const pageAfter = await fetch(`${server.url}/practice`);
      assert.equal(pageAfter.status, 200);
    } finally {
      await server.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
