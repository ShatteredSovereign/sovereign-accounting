import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { Script } from 'node:vm';
import { buildClientAppJs } from '../src/ui/client-app.ts';
import { buildDesignSystemCss } from '../src/ui/design-system/tokens.ts';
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

describe('v3 reports layout, dropzone feedback, and terms overlay', () => {
  it('emits full-width report tables, wrapping source names, dropzone labels, and a lighter terms overlay', async () => {
    const css = buildDesignSystemCss();
    assert.match(css, /table-layout:\s*fixed/);
    assert.match(css, /\.sov-reports-table td\.sov-num/);
    assert.match(css, /body\.sov-drawer-open \.sov-main/);
    assert.match(css, /Release to ingest file|sov-dropzone-active/);
    assert.match(css, /rgba\(18,17,24,0\.40\)/);
    assert.doesNotMatch(css, /rgba\(0,0,0,0\.78\)/);
    const js = buildClientAppJs();
    assert.doesNotThrow(() => new Script(js));
    assert.match(js, /Release to ingest file/);
    assert.match(js, /dragenter/);
    assert.match(js, /sov-drawer-open/);

    const workDir = tempDir();
    const dataDir = tempDir();
    const srv = await startSaUiServer({ dir: workDir, dataDir, port: 0 });
    try {
      const before = await (await fetch(`${srv.url}/`)).text();
      assert.match(before, /sov-terms-backdrop/);
      await acceptAndSetup(srv.url, srv.csrfToken, 'Layout Fit LLC');
      await fetch(`${srv.url}/api/import`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Sovereign-CSRF': srv.csrfToken },
        body: JSON.stringify({
          filename: 'very-long-source-document-name-for-review-queue-preview.csv',
          content: 'date,description,amount\n2026-03-01,Opening owner capital deposit,10000.00\n2026-03-02,ACH DEPOSIT ACME LLC INV 1042,2450.00\n',
          bankAccount: '1000',
        }),
      });
      await fetch(`${srv.url}/api/proposals/approve`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Sovereign-CSRF': srv.csrfToken },
        body: JSON.stringify({}),
      });
      const reports = await (await fetch(`${srv.url}/reports`)).text();
      assert.match(reports, /Balance Sheet \(Assets:/);
      assert.match(reports, /sov-reports-table/);
      assert.match(reports, /data-testid="reports-trial-balance"/);
      assert.match(reports, /data-testid="reports-balance-sheet"/);
      assert.doesNotMatch(reports, /sov-split/);
      const tx = await (await fetch(`${srv.url}/transactions`)).text();
      assert.match(tx, /sov-source-name/);
      assert.match(tx, /very-long-source-document-name-for-review-queue-preview\.csv/);
      const home = await (await fetch(`${srv.url}/`)).text();
      assert.match(home, /data-active-label="Release to ingest file"/);
    } finally {
      await srv.close();
    }
  });
});
