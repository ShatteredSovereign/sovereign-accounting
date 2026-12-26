import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { main } from '../../src/cli/main.ts';
import { Books } from '../../src/core/books.ts';
import { startSaUiServer } from '../../src/ui/server.ts';

async function runCli(argv: string[]): Promise<{ code: number; out: string; err: string }> {
  let out = '';
  let err = '';
  const code = await main(argv, {
    out: (s) => { out += s; },
    err: (s) => { err += s; },
    interactive: false,
    prompt: () => Promise.resolve(''),
  });
  return { code, out, err };
}

function seedBooks(booksPath: string, dir: string): void {
  const books = Books.create(booksPath, { name: 'UI MultiBook LLC' });
  books.addActor({ handle: 'owner', kind: 'human', displayName: 'Owner' });
  books.addAccount({ number: '1000', name: 'Cash', class: 'A' }, 'owner');
  books.addAccount({ number: '1500', name: 'Equipment', class: 'A' }, 'owner');
  books.addAccount({ number: '2000', name: 'Payables', class: 'L' }, 'owner');
  books.addAccount({ number: '3000', name: 'Equity', class: 'E' }, 'owner');
  books.addAccount({ number: '4000', name: 'Revenue', class: 'R' }, 'owner');
  books.addAccount({ number: '5000', name: 'Expenses', class: 'X' }, 'owner');
  const srcPath = join(dir, 'src.txt');
  writeFileSync(srcPath, 'seed', 'utf8');
  const src = books.addSource({ path: srcPath, provenance: 'client' }, 'owner');
  const p = books.propose(
    {
      date: '2026-01-15',
      memo: 'Revenue',
      lines: [
        { account: '1000', amountCents: 5_000_000n },
        { account: '4000', amountCents: -5_000_000n },
      ],
      cites: [{ source: src.displayNo }],
    },
    'owner',
  );
  books.sign({ subject: `proposal:${p.id}`, role: 'approver', contentHash: p.contentHash, statement: 'ok' }, 'owner');
  books.post(p.id, 'owner');
  books.close();
}

describe('Tranche 3 CLI & sa ui integration (Multi-Book & Assurance)', () => {
  it('runs lens-compare, covenant-sim, assurance-init, and sum-report via CLI', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'sa-t3-cli-'));
    const booksPath = join(dir, 'books.sqlite');
    try {
      seedBooks(booksPath, dir);

      const cmp = await runCli(['lens-compare', '--books', booksPath, '--json']);
      assert.equal(cmp.code, 0);
      const cmpJson = JSON.parse(cmp.out) as { projections: unknown[] };
      assert.equal(cmpJson.projections.length, 3);

      const scenPath = join(dir, 'scenarios.json');
      writeFileSync(
        scenPath,
        JSON.stringify([
          {
            id: 'base',
            name: 'Base',
            electionKind: 'de_minimis_safe_harbor',
            annualDebtServiceCents: '1000000',
            totalDebtCents: '4000000',
            covenants: { minDscrBps: 12500 },
          },
        ]),
        'utf8',
      );
      const sim = await runCli(['covenant-sim', scenPath, '--books', booksPath, '--json']);
      assert.equal(sim.code, 0);
      const simJson = JSON.parse(sim.out) as { anyBreach: boolean }[];
      assert.equal(simJson[0]?.anyBreach, false);

      const init = await runCli([
        'assurance-init',
        '--books',
        booksPath,
        '--profile',
        'audit',
        '--tax-year',
        '2026',
        '--overall',
        '1000000',
        '--performance',
        '750000',
        '--trivial',
        '50000',
        '--json',
      ]);
      assert.equal(init.code, 0);
      assert.match(init.out, /AU-C/);

      const sum = await runCli(['sum-report', '--books', booksPath, '--tax-year', '2026', '--json']);
      assert.equal(sum.code, 0);
      assert.match(sum.out, /"conclusion": "pass"/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('serves all 7 multibook/assurance API routes with CSRF, strict CSP, and CPA-only card disclosure', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'sa-t3-ui-'));
    const booksPath = join(dir, 'books.sqlite');
    seedBooks(booksPath, dir);
    const server = await startSaUiServer({ dir, booksPath });
    try {
      const headers = { 'Content-Type': 'application/json', 'X-Sovereign-CSRF': server.csrfToken };

      // CSRF protection blocks POST without token
      const noCsrf = await fetch(`${server.url}/api/multibook/adjustment`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      assert.equal(noCsrf.status, 403);

      // POST /api/multibook/adjustment + GET /api/multibook/compare
      const addAdj = await fetch(`${server.url}/api/multibook/adjustment`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          lensId: 'tax',
          kind: 'book_to_tax',
          debitAccount: '5000',
          creditAccount: '1500',
          amountCents: '250000',
          rationale: 'Sec 179 UI test',
          effectiveDate: '2026-06-01',
          authorityRef: 'IRC-179',
        }),
      });
      assert.equal(addAdj.status, 201);

      const cmpRes = await fetch(`${server.url}/api/multibook/compare`);
      assert.equal(cmpRes.status, 200);
      const cmpBody = (await cmpRes.json()) as { bookToTaxBridge: { totalPermanentCents: string } };
      assert.equal(cmpBody.bookToTaxBridge.totalPermanentCents, '-250000');

      // POST /api/multibook/covenant
      const covRes = await fetch(`${server.url}/api/multibook/covenant`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          annualDebtServiceCents: '1000000',
          totalDebtCents: '4000000',
          covenants: { minDscrBps: 12500 },
        }),
      });
      assert.equal(covRes.status, 200);
      const covBody = (await covRes.json()) as { anyBreach: boolean };
      assert.equal(covBody.anyBreach, false);

      // POST /api/assurance/profile + proposed-je + decide + GET summary
      const profRes = await fetch(`${server.url}/api/assurance/profile`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          engagementYear: 2026,
          kind: 'audit',
          overallMaterialityCents: '500000',
          performanceMaterialityCents: '350000',
          trivialThresholdCents: '25000',
        }),
      });
      assert.equal(profRes.status, 201);

      const jeRes = await fetch(`${server.url}/api/assurance/proposed-je`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          engagementYear: 2026,
          date: '2026-12-31',
          memo: 'Unrecorded AP',
          rationale: 'Late vendor bill',
          misstatementKind: 'factual',
          lines: [
            { account: '5000', amountCents: '600000' },
            { account: '2000', amountCents: '-600000' },
          ],
        }),
      });
      assert.equal(jeRes.status, 201);
      const jeBody = (await jeRes.json()) as { proposedJe: { id: string } };

      const decRes = await fetch(`${server.url}/api/assurance/proposed-je/decide`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ id: jeBody.proposedJe.id, decision: 'pass', decidedBy: 'owner' }),
      });
      assert.equal(decRes.status, 200);

      const sumRes = await fetch(`${server.url}/api/assurance/summary?year=2026`);
      assert.equal(sumRes.status, 200);
      const sumBody = (await sumRes.json()) as { sum: { conclusion: string } };
      assert.equal(sumBody.sum.conclusion, 'material_breach');

      // Guided mode hides CPA-only cards; CPA mode renders them with strict CSP (zero inline style/onclick)
      server.session.viewDensity = 'guided';
      const guidedReports = await (await fetch(`${server.url}/reports`)).text();
      assert.equal(guidedReports.includes('book-to-tax-bridge'), false);

      server.session.viewDensity = 'cpa';
      const cpaReportsRes = await fetch(`${server.url}/reports`);
      const cpaReports = await cpaReportsRes.text();
      assert.ok(cpaReportsRes.headers.get('content-security-policy')?.includes("default-src 'self'"));
      assert.equal(cpaReports.includes('book-to-tax-bridge'), true);
      assert.equal(cpaReports.includes('onclick='), false);
      assert.equal(cpaReports.includes('style='), false);

      const cpaFirmRes = await fetch(`${server.url}/firm`);
      const cpaFirm = await cpaFirmRes.text();
      assert.equal(cpaFirm.includes('assurance-profile-summary'), true);
      assert.equal(cpaFirm.includes('onclick='), false);
      assert.equal(cpaFirm.includes('style='), false);
    } finally {
      await server.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
