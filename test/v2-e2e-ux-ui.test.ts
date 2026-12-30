import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { Script } from 'node:vm';
import { extractClientSlug } from '../src/ingestion/classify.ts';
import { readIngestedIndex, runWholeFolderIngestion } from '../src/ingestion/engine.ts';
import { buildClientAppJs } from '../src/ui/client-app.ts';
import { startSaUiServer } from '../src/ui/server.ts';
import { tempDir } from './helpers.ts';

async function acceptAndSetup(url: string, csrf: string, name: string): Promise<void> {
  await fetch(`${url}/api/terms/accept`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Sovereign-CSRF': csrf },
    body: JSON.stringify({ accepted: true, acceptedBy: 'Owner' }),
  });
  const setup = await fetch(`${url}/api/setup`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Sovereign-CSRF': csrf },
    body: JSON.stringify({ tier: 'business', name, templateId: 'sole-prop-schedule-c', ownerHandle: 'owner', ownerName: 'Owner' }),
  });
  assert.equal(setup.status, 201);
}

describe('v2 assistant, reports, banner, and ingestion polish', () => {
  it('persists assistant chat in sessionStorage and renders separate message bubbles', async () => {
    const js = buildClientAppJs();
    assert.doesNotThrow(() => new Script(js));
    assert.match(js, /sessionStorage/);
    assert.match(js, /sov-chat-bubble/);
    assert.match(js, /restoreChatHistory/);
    assert.doesNotMatch(js, /You: ' \+ chatPrompt \+ ' \| Assistant:/);
    const workDir = tempDir();
    const dataDir = tempDir();
    const srv = await startSaUiServer({ dir: workDir, dataDir, port: 0 });
    try {
      await acceptAndSetup(srv.url, srv.csrfToken, 'Chat Persist LLC');
      const home = await (await fetch(`${srv.url}/`)).text();
      assert.match(home, /data-chat-key="/);
      assert.match(home, /sov-chat-history/);
    } finally {
      await srv.close();
    }
  });

  it('shows Current Period Net Income and matching Balance Sheet totals on /reports', async () => {
    const workDir = tempDir();
    const dataDir = tempDir();
    const srv = await startSaUiServer({ dir: workDir, dataDir, port: 0 });
    try {
      await acceptAndSetup(srv.url, srv.csrfToken, 'Report Tie LLC');
      await fetch(`${srv.url}/api/import`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Sovereign-CSRF': srv.csrfToken },
        body: JSON.stringify({
          filename: 'bank.csv',
          content: 'date,description,amount\n2026-03-01,Opening owner capital deposit,10000.00\n2026-03-02,ACH DEPOSIT ACME LLC INV 1042,2450.00\n2026-03-03,Office rent March,-1800.00\n',
          bankAccount: '1000',
        }),
      });
      await fetch(`${srv.url}/api/proposals/approve`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Sovereign-CSRF': srv.csrfToken },
        body: JSON.stringify({}),
      });
      const reports = await (await fetch(`${srv.url}/reports`)).text();
      assert.match(reports, /Current Period Net Income/);
      assert.match(reports, /data-testid="bs-current-net-income"/);
      assert.match(reports, /Total Equity/);
      assert.match(reports, /Total Liabilities &amp; Equity/);
      assert.match(reports, /data-testid="bs-total-assets"/);
      assert.match(reports, /10,650\.00/);
    } finally {
      await srv.close();
    }
  });

  it('clears the duplicate-skipped banner after approve and defaults ingestion client to the entity name', async () => {
    const workDir = tempDir();
    const dataDir = tempDir();
    const srv = await startSaUiServer({ dir: workDir, dataDir, port: 0 });
    try {
      await acceptAndSetup(srv.url, srv.csrfToken, 'Acme Test Consulting LLC');
      const csv = 'date,description,amount\n2026-03-01,Opening owner capital deposit,1000.00\n';
      const ofx = 'OFXHEADER:100\nDATA:OFXSGML\n<OFX><BANKMSGSRSV1><STMTTRNRS><STMTRS><BANKTRANLIST>\n<STMTTRN>\n<TRNTYPE>CREDIT\n<DTPOSTED>20260301\n<TRNAMT>1000.00\n<FITID>OFX-1\n<NAME>Opening owner capital deposit\n</STMTTRN>\n</BANKTRANLIST></STMTRS></STMTTRNRS></BANKMSGSRSV1></OFX>';
      const postImport = (filename: string, content: string) => fetch(`${srv.url}/api/import`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Sovereign-CSRF': srv.csrfToken },
        body: JSON.stringify({ filename, content, bankAccount: '1000' }),
      });
      await postImport('bank.csv', csv);
      await postImport('bank.ofx', ofx);
      const warned = await (await fetch(`${srv.url}/transactions`)).text();
      assert.match(warned, /Skipped 1 duplicate transaction/);
      await fetch(`${srv.url}/api/proposals/approve`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Sovereign-CSRF': srv.csrfToken },
        body: JSON.stringify({}),
      });
      const cleared = await (await fetch(`${srv.url}/transactions`)).text();
      assert.doesNotMatch(cleared, /import-duplicate-banner/);
      assert.match(cleared, /Intake Results/);

      const srcDir = tempDir();
      mkdirSync(join(srcDir, '2025'), { recursive: true });
      writeFileSync(join(srcDir, '2025', 'receipt.txt'), 'synthetic receipt\n');
      const ingest = await fetch(`${srv.url}/api/ingestion/run`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Sovereign-CSRF': srv.csrfToken },
        body: JSON.stringify({ sourceDir: srcDir }),
      });
      assert.equal(ingest.status, 200);
      const page = await (await fetch(`${srv.url}/ingestion`)).text();
      assert.match(page, /Acme Test Consulting LLC/);
      assert.doesNotMatch(page, /default-client/);
    } finally {
      await srv.close();
    }
  });

  it('uses the fallback client label only when no client subfolder matches', async () => {
    assert.equal(extractClientSlug('2024/solo.pdf'), 'default-client');
    assert.equal(extractClientSlug('2024/solo.pdf', 'Acme Test Consulting LLC'), 'Acme Test Consulting LLC');
    assert.equal(extractClientSlug('2024/solo.pdf', '   '), 'default-client');
    const dataDir = tempDir();
    const srcDir = tempDir();
    mkdirSync(join(srcDir, '2025'), { recursive: true });
    writeFileSync(join(srcDir, '2025', 'note.txt'), 'legacy note\n');
    await runWholeFolderIngestion({ dataDir, sourceDir: srcDir, defaultClient: 'Acme Test Consulting LLC' });
    assert.equal(readIngestedIndex(dataDir)[0]?.clientSlug, 'Acme Test Consulting LLC');
  });
});
