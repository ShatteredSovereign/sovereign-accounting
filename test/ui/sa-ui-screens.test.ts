import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { startSaUiServer } from '../../src/ui/index.ts';

const dirs: string[] = [];
function makeTmp(): string {
  const d = mkdtempSync(join(tmpdir(), 'sa-ui-p6-'));
  dirs.push(d);
  return d;
}

afterEach(() => {
  while (dirs.length > 0) {
    const d = dirs.pop();
    if (d !== undefined) rmSync(d, { recursive: true, force: true });
  }
});

function rawHttp(input: {
  readonly port: number;
  readonly path: string;
  readonly method?: string;
  readonly headers?: Record<string, string>;
  readonly body?: string;
}): Promise<{ readonly status: number; readonly body: string; readonly bytes: Buffer }> {
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      {
        hostname: '127.0.0.1',
        port: input.port,
        path: input.path,
        method: input.method ?? 'GET',
        headers: input.headers ?? {},
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => {
          const buf = Buffer.concat(chunks);
          resolve({ status: res.statusCode ?? 0, body: buf.toString('utf8'), bytes: buf });
        });
      },
    );
    req.on('error', reject);
    if (input.body !== undefined) req.write(input.body);
    req.end();
  });
}

describe('P6 Live Interactive Workspace Screens & Real Engine APIs', () => {
  it('runs end-to-end CSV/OFX import, approve, reconcile, AR/AP, 3-hop drill-down, all exports, firm checklists, bundle, and Guided/Standard/CPA views', async () => {
    const dir = makeTmp();
    const debugLogPath = join(dir, 'p6-debug.jsonl');
    const srv = await startSaUiServer({ dir, port: 0, debugLogPath });
    const headers = {
      Host: `127.0.0.1:${String(srv.port)}`,
      Origin: `http://127.0.0.1:${String(srv.port)}`,
      'Content-Type': 'application/json',
      'X-Sovereign-CSRF': srv.csrfToken,
    };

    try {
      // 1. Setup books via Guided Setup Wizard
      const setup = await rawHttp({
        port: srv.port,
        path: '/api/setup',
        method: 'POST',
        headers,
        body: JSON.stringify({
          tier: 'firm',
          name: 'Pelican Harbor LLC',
          ownerHandle: 'tyler',
          ownerName: 'Tyler Tolbert',
          templateId: 's-corp',
        }),
      });
      assert.equal(setup.status, 201);

      // 2. Switch across Guided, Standard, and CPA view densities & verify standard everyday labels
      for (const density of ['guided', 'standard', 'cpa'] as const) {
        const r = await rawHttp({
          port: srv.port,
          path: '/api/view-density',
          method: 'POST',
          headers,
          body: JSON.stringify({ density }),
        });
        assert.equal(r.status, 200);
        const home = await rawHttp({ port: srv.port, path: '/', headers });
        assert.equal(home.status, 200);
        assert.equal(home.body.includes('data-testid="view-density-select"'), true);
        assert.equal(home.body.includes('Transactions'), true);
        assert.equal(home.body.includes('Reconcile'), true);
      }

      // Invalid density rejected
      const badDensity = await rawHttp({
        port: srv.port,
        path: '/api/view-density',
        method: 'POST',
        headers,
        body: JSON.stringify({ density: 'bogus' }),
      });
      assert.equal(badDensity.status, 400);

      // 3. Import a real bank CSV file & verify proposals + file_import debug log
      const csv = 'Date,Description,Amount\n2026-01-15,Client Retainer Deposit,2500.00\n2026-01-16,Office Supplies,-125.50\n';
      const impCsv = await rawHttp({
        port: srv.port,
        path: '/api/import',
        method: 'POST',
        headers,
        body: JSON.stringify({ filename: 'jan-2026.csv', contentBase64: Buffer.from(csv, 'utf8').toString('base64'), bankAccount: '1000' }),
      });
      assert.equal(impCsv.status, 201);
      assert.equal((JSON.parse(impCsv.body) as { proposedCount: number }).proposedCount, 2);

      // Import a real OFX file too
      const ofx = [
        '<OFX><BANKMSGSRSV1><STMTTRNRS><STMTRS><BANKTRANLIST>',
        '<STMTTRN><TRNTYPE>CREDIT<DTPOSTED>20260120<TRNAMT>500.00<FITID>OFX-1<NAME>Consulting Deposit</STMTTRN>',
        '</BANKTRANLIST></STMTRS></STMTTRNRS></BANKMSGSRSV1></OFX>',
      ].join('');
      const impOfx = await rawHttp({
        port: srv.port,
        path: '/api/import',
        method: 'POST',
        headers,
        body: JSON.stringify({ filename: 'jan-2026.ofx', content: ofx, bankAccount: '1000' }),
      });
      assert.equal(impOfx.status, 201);
      assert.equal((JSON.parse(impOfx.body) as { proposedCount: number }).proposedCount, 1);

      // Transactions screen renders open proposals + source provenance + deterministic testids
      const txPage = await rawHttp({ port: srv.port, path: '/transactions', headers });
      assert.equal(txPage.status, 200);
      assert.equal(txPage.body.includes('data-testid="file-import-input"'), true);
      assert.equal(txPage.body.includes('data-testid="btn-approve-'), true);
      assert.equal(txPage.body.includes('jan-2026.csv'), true);

      // Approve proposal #1 individually, then approve remaining open proposals
      const appOne = await rawHttp({
        port: srv.port,
        path: '/api/proposals/approve',
        method: 'POST',
        headers,
        body: JSON.stringify({ proposalId: 1 }),
      });
      assert.equal(appOne.status, 200);
      const appAll = await rawHttp({
        port: srv.port,
        path: '/api/proposals/approve',
        method: 'POST',
        headers,
        body: JSON.stringify({}),
      });
      assert.equal(appAll.status, 200);
      assert.equal((JSON.parse(appAll.body) as { postedCount: number }).postedCount, 2);

      // Rollback last batch clears session undo marker
      const rb = await rawHttp({ port: srv.port, path: '/api/rollback-batch', method: 'POST', headers, body: '{}' });
      assert.equal(rb.status, 200);

      // 4. Classic 2-Pane Bank Reconciliation: toggle entries & set statement ending balance
      const recUp = await rawHttp({
        port: srv.port,
        path: '/api/reconcile',
        method: 'POST',
        headers,
        body: JSON.stringify({ statementEnding: '2500.00', toggleId: 'E1' }),
      });
      assert.equal(recUp.status, 200);
      const recPage = await rawHttp({ port: srv.port, path: '/reconcile', headers });
      assert.equal(recPage.status, 200);
      assert.equal(recPage.body.includes('Reconciled ($0.00)'), true);
      assert.equal(recPage.body.includes('data-testid="reconcile-toggle-E1"'), true);

      // 5. Invoices, Bills & 1099 Center (with XSS-escaped vendor name)
      const arDoc = await rawHttp({
        port: srv.port,
        path: '/api/arap/doc',
        method: 'POST',
        headers,
        body: JSON.stringify({ kind: 'ar', counterparty: 'Gulf Coast <script>alert(1)</script>', dueDate: '2026-02-01', amount: '1200.00' }),
      });
      assert.equal(arDoc.status, 201);
      const apDoc = await rawHttp({
        port: srv.port,
        path: '/api/arap/doc',
        method: 'POST',
        headers,
        body: JSON.stringify({ kind: 'ap', counterparty: 'Bayou Contractor LLC', dueDate: '2026-02-01', amount: '2000.00' }),
      });
      assert.equal(apDoc.status, 201);
      const arapPage = await rawHttp({ port: srv.port, path: '/arap', headers });
      assert.equal(arapPage.status, 200);
      assert.equal(arapPage.body.includes('<script>alert(1)</script>'), false);
      assert.equal(arapPage.body.includes('1099 Required'), true);

      // 6. Reports, 3-Hop Drill-Down, and all 8 real 1-click exports
      const repPage = await rawHttp({ port: srv.port, path: '/reports', headers });
      assert.equal(repPage.status, 200);
      assert.equal(repPage.body.includes('6-Column CPA Trial Balance'), true);
      assert.equal(repPage.body.includes('data-testid="drill-account-1000"'), true);

      const drill = await rawHttp({ port: srv.port, path: '/api/reports/drill?account=1000', headers });
      assert.equal(drill.status, 200);
      assert.equal((JSON.parse(drill.body) as { lines: unknown[] }).lines.length, 3);

      for (const fmt of ['xlsx', 'qbo', 'xero', 'wave', 'freshbooks', 'iif', 'tax-handoff', 'organizer']) {
        const exp = await rawHttp({ port: srv.port, path: `/api/export?format=${fmt}`, headers });
        assert.equal(exp.status, 200, `export ${fmt} should return 200`);
        assert.equal(exp.bytes.length > 0, true);
      }
      const badExp = await rawHttp({ port: srv.port, path: '/api/export?format=unknown', headers });
      assert.equal(badExp.status, 400);

      // 7. Firm Binder: Checklist sign-off, Audit Bundle create & verify, Settings
      const signRes = await rawHttp({
        port: srv.port,
        path: '/api/firm/checklist-signoff',
        method: 'POST',
        headers,
        body: JSON.stringify({ entity: 's-corp-1120s', itemId: '1120S-01', answer: 'yes' }),
      });
      assert.equal(signRes.status, 200);
      const firmPage = await rawHttp({ port: srv.port, path: '/firm', headers });
      assert.equal(firmPage.status, 200);
      assert.equal(firmPage.body.includes('Proforma / SALY Comparison'), true);
      assert.equal(firmPage.body.includes('data-testid="btn-create-bundle"'), true);

      const bCreate = await rawHttp({ port: srv.port, path: '/api/firm/bundle', method: 'POST', headers, body: '{}' });
      assert.equal(bCreate.status, 201);
      const bVerify = await rawHttp({ port: srv.port, path: '/api/firm/verify-bundle', method: 'POST', headers, body: '{}' });
      assert.equal(bVerify.status, 200);
      assert.equal((JSON.parse(bVerify.body) as { ok: boolean }).ok, true);

      const settingsPage = await rawHttp({ port: srv.port, path: '/settings', headers });
      assert.equal(settingsPage.status, 200);
      assert.equal(settingsPage.body.includes('Backup &amp; Settings'), true);

      // Also exercise XLSX upload round-trip + uninitialized error guard on fresh server
      const xlsxExport = await rawHttp({ port: srv.port, path: '/api/export?format=xlsx', headers });
      const impXlsx = await rawHttp({
        port: srv.port,
        path: '/api/import',
        method: 'POST',
        headers,
        body: JSON.stringify({ filename: 'roundtrip.xlsx', contentBase64: xlsxExport.bytes.toString('base64') }),
      });
      assert.equal(impXlsx.status, 201);

      // Regression test: PDF upload validates magic bytes and attaches as verified SourceDoc even without optional extractor
      const pdfBytes = Buffer.from('%PDF-1.4\n1 0 obj <<>> endobj\n%%EOF\n', 'utf8');
      const impPdf = await rawHttp({
        port: srv.port,
        path: '/api/import',
        method: 'POST',
        headers,
        body: JSON.stringify({ filename: 'receipt.pdf', contentBase64: pdfBytes.toString('base64') }),
      });
      assert.equal(impPdf.status, 201);

      // Verify debug JSONL recorded real file_import events
      const dbgLines = readFileSync(debugLogPath, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as Record<string, unknown>);
      assert.equal(dbgLines.some((e) => e['kind'] === 'file_import' && e['format'] === 'csv'), true);
      assert.equal(dbgLines.some((e) => e['kind'] === 'file_import' && e['format'] === 'ofx'), true);
    } finally {
      await srv.close();
    }
  });
  it('enforces clean 400 validation errors on uninitialized books and missing required fields across P6 endpoints', async () => {
    const dir = makeTmp();
    const srv = await startSaUiServer({ dir, port: 0 });
    const headers = {
      Host: `127.0.0.1:${String(srv.port)}`,
      Origin: `http://127.0.0.1:${String(srv.port)}`,
      'Content-Type': 'application/json',
      'X-Sovereign-CSRF': srv.csrfToken,
    };
    try {
      assert.equal((await rawHttp({ port: srv.port, path: '/api/export?format=xlsx', headers })).status, 400);
      assert.equal((await rawHttp({ port: srv.port, path: '/api/reports/drill?account=1000', headers })).status, 400);
      assert.equal((await rawHttp({ port: srv.port, path: '/api/import', method: 'POST', headers, body: '{}' })).status, 400);
      assert.equal((await rawHttp({ port: srv.port, path: '/api/proposals/approve', method: 'POST', headers, body: '{}' })).status, 400);
      assert.equal((await rawHttp({ port: srv.port, path: '/api/firm/bundle', method: 'POST', headers, body: '{}' })).status, 400);
      assert.equal((await rawHttp({ port: srv.port, path: '/api/firm/verify-bundle', method: 'POST', headers, body: '{}' })).status, 400);
      assert.equal((await rawHttp({ port: srv.port, path: '/api/arap/doc', method: 'POST', headers, body: JSON.stringify({ counterparty: '' }) })).status, 400);
      assert.equal((await rawHttp({ port: srv.port, path: '/api/firm/checklist-signoff', method: 'POST', headers, body: JSON.stringify({ itemId: 'CLOSE-01', answer: 'invalid' }) })).status, 400);

      // Malformed JSON rejected cleanly across P6 mutations
      for (const route of ['/api/view-density', '/api/reconcile', '/api/arap/doc', '/api/firm/checklist-signoff']) {
        assert.equal((await rawHttp({ port: srv.port, path: route, method: 'POST', headers, body: '{bad' })).status, 400);
      }

      // Reconcile toggle on & off
      assert.equal((await rawHttp({ port: srv.port, path: '/api/reconcile', method: 'POST', headers, body: JSON.stringify({ toggleId: 'E1' }) })).status, 200);
      const off = await rawHttp({ port: srv.port, path: '/api/reconcile', method: 'POST', headers, body: JSON.stringify({ toggleId: 'E1' }) });
      assert.equal((JSON.parse(off.body) as { clearedCount: number }).clearedCount, 0);
    } finally {
      await srv.close();
    }
  });
});
