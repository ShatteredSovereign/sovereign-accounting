import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import {
  AssuranceStore,
  acceptAndPostProposedJe,
  createAssuranceProfile,
  createProposedJeRecord,
  evaluateSum,
  passProposedJe,
  updateProcedureStatus,
} from '../../src/assurance/index.ts';
import { main } from '../../src/cli/main.ts';
import { Books } from '../../src/core/books.ts';
import {
  MultiBookStore,
  assertAdjustmentKind,
  assertElectionKind,
  parseStrictCents,
  simulateFpaScenario,
  validateLensAdjustment,
} from '../../src/multibook/index.ts';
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

function makeBooks(dir: string, name: string): string {
  const p = join(dir, 'books.sqlite');
  const books = Books.create(p, { name });
  books.addActor({ handle: 'owner', kind: 'human', displayName: 'Owner' });
  books.addAccount({ number: '1000', name: 'Cash', class: 'A' }, 'owner');
  books.addAccount({ number: '1500', name: 'Equipment', class: 'A' }, 'owner');
  books.addAccount({ number: '2000', name: 'Payables', class: 'L' }, 'owner');
  books.addAccount({ number: '3000', name: 'Equity', class: 'E' }, 'owner');
  books.addAccount({ number: '4000', name: 'Revenue', class: 'R' }, 'owner');
  books.addAccount({ number: '5000', name: 'Expenses', class: 'X' }, 'owner');
  books.close();
  return p;
}

describe('Tranche 3 Hostile-Reviewer & Edge-Case Suite', () => {
  it('enforces strict cross-client isolation for MultiBookStore and AssuranceStore', () => {
    const dirA = mkdtempSync(join(tmpdir(), 'sa-iso-a-'));
    const dirB = mkdtempSync(join(tmpdir(), 'sa-iso-b-'));
    try {
      const booksA = makeBooks(dirA, 'Client A');
      const booksB = makeBooks(dirB, 'Client B');

      const mbA = MultiBookStore.open(booksA);
      mbA.saveCustomLens({ id: 'client_a_lens', name: 'Client A Only' });
      mbA.addAdjustment({
        lensId: 'tax',
        kind: 'book_to_tax',
        debitAccount: '5000',
        creditAccount: '1500',
        amountCents: 100_000n,
        rationale: 'Client A secret',
        effectiveDate: '2026-06-01',
        authorityRef: 'IRC-179',
        reversible: true,
      });
      mbA.close();

      const mbB = MultiBookStore.open(booksB);
      assert.equal(mbB.listCustomLenses().length, 0);
      assert.equal(mbB.listAdjustments().length, 0);
      mbB.close();

      const assA = AssuranceStore.open(booksA);
      assA.saveProfile(
        createAssuranceProfile({
          clientId: 'client-a',
          engagementYear: 2026,
          kind: 'audit',
          materiality: { overallMaterialityCents: 500_000n, performanceMaterialityCents: 350_000n, trivialThresholdCents: 25_000n },
        }),
      );
      assA.close();

      const assB = AssuranceStore.open(booksB);
      assert.equal(assB.getProfile(), null);
      assert.equal(assB.listProposedJes().length, 0);
      assB.close();
    } finally {
      rmSync(dirA, { recursive: true, force: true });
      rmSync(dirB, { recursive: true, force: true });
    }
  });

  it('exercises validation, zero-denominator covenants, equity/asset SUM effects, and state guards', () => {
    const dir = mkdtempSync(join(tmpdir(), 'sa-edge-'));
    const booksPath = makeBooks(dir, 'Edge Co');
    const books = Books.open(booksPath);
    try {
      assert.equal(parseStrictCents(42n, 'x'), 42n);
      assert.throws(() => assertAdjustmentKind('invalid_kind'), /Invalid lens adjustment kind/);
      assert.throws(() => assertElectionKind('invalid_elec'), /Invalid FP&A election kind/);
      assert.throws(
        () =>
          validateLensAdjustment(
            {
              lensId: 'tax',
              kind: 'book_to_tax',
              debitAccount: '5000',
              creditAccount: '1000',
              amountCents: 100n,
              rationale: 'x',
              effectiveDate: '2026-01-01',
              authorityRef: 'ref',
              reversible: true,
              taxDiffKind: 'bogus' as 'permanent',
            },
            'id1',
          ),
        /permanent or temporary/,
      );

      // Zero debt service / zero EBITDA -> breach when thresholds set
      const cov = simulateFpaScenario(books, {
        id: 'zero-denom',
        name: 'Zero Denom',
        electionKind: 'custom',
        adjustments: [],
        annualDebtServiceCents: 0n,
        totalDebtCents: 100_000n,
        covenants: { minDscrBps: 12_500, maxLeverageBps: 30_000, minCurrentRatioBps: 15_000, minNetWorthCents: 100n },
      });
      assert.equal(cov.dscrBps, null);
      assert.equal(cov.anyBreach, true);

      // Assurance validation edge cases
      assert.throws(
        () =>
          createAssuranceProfile({
            clientId: 'c',
            engagementYear: 2026,
            kind: 'bogus' as 'audit',
            materiality: { overallMaterialityCents: 100n, performanceMaterialityCents: 50n, trivialThresholdCents: 10n },
          }),
        /compilation, review, or audit/,
      );
      assert.throws(
        () =>
          createAssuranceProfile({
            clientId: 'c',
            engagementYear: 1800,
            kind: 'audit',
            materiality: { overallMaterialityCents: 100n, performanceMaterialityCents: 50n, trivialThresholdCents: 10n },
          }),
        /engagementYear/,
      );
      assert.throws(
        () =>
          createAssuranceProfile({
            clientId: 'c',
            engagementYear: 2026,
            kind: 'audit',
            materiality: { overallMaterialityCents: 100n, performanceMaterialityCents: 0n, trivialThresholdCents: 0n },
          }),
        /performanceMaterialityCents must be > 0/,
      );
      assert.throws(
        () =>
          createAssuranceProfile({
            clientId: 'c',
            engagementYear: 2026,
            kind: 'audit',
            materiality: { overallMaterialityCents: 100n, performanceMaterialityCents: 50n, trivialThresholdCents: -1n },
          }),
        /trivialThresholdCents must be >= 0/,
      );

      const prof = createAssuranceProfile({
        clientId: 'c',
        engagementYear: 2026,
        kind: 'review',
        materiality: { overallMaterialityCents: 100_000n, performanceMaterialityCents: 75_000n, trivialThresholdCents: 5_000n },
      });
      assert.throws(() => updateProcedureStatus(prof, 'missing-id', { status: 'completed', actor: 'owner' }), /not found/);

      // Proposed JE edge cases: bad kind, empty memo, auto-create human approver, cannot accept passed JE
      assert.throws(
        () =>
          createProposedJeRecord({
            engagementYear: 2026,
            date: '2026-12-31',
            memo: 'm',
            rationale: 'r',
            misstatementKind: 'bad' as 'factual',
            lines: [
              { account: '1000', amountCents: 100n },
              { account: '3000', amountCents: -100n },
            ],
            proposedBy: 'owner',
          }),
        /misstatementKind/,
      );
      assert.throws(
        () =>
          createProposedJeRecord({
            engagementYear: 2026,
            date: '2026-12-31',
            memo: '',
            rationale: 'r',
            misstatementKind: 'factual',
            lines: [
              { account: '1000', amountCents: 100n },
              { account: '3000', amountCents: -100n },
            ],
            proposedBy: 'owner',
          }),
        /non-empty/,
      );

      const eqJe = passProposedJe(
        createProposedJeRecord({
          engagementYear: 2026,
          date: '2026-12-31',
          memo: 'Equity reclass',
          rationale: 'Balance sheet equity check',
          misstatementKind: 'factual',
          lines: [
            { account: '1000', amountCents: 50_000n },
            { account: '3000', amountCents: -50_000n },
          ],
          proposedBy: 'owner',
        }),
        { decidedBy: 'owner' },
      );
      assert.throws(() => acceptAndPostProposedJe(books, eqJe, { decidedBy: 'owner' }), /already passed/);
      const sum = evaluateSum(books, prof, [eqJe]);
      assert.equal(sum.totalAssetsEffectCents, 50_000n);
      assert.equal(sum.totalEquityEffectCents, 50_000n);

      // Auto-create human approver on accept
      const postJe = createProposedJeRecord({
        engagementYear: 2026,
        date: '2026-12-31',
        memo: 'Auto-actor AJE',
        rationale: 'Verify new human actor auto-registration',
        misstatementKind: 'factual',
        lines: [
          { account: '5000', amountCents: 10_000n },
          { account: '2000', amountCents: -10_000n },
        ],
        proposedBy: 'owner',
      });
      const posted = acceptAndPostProposedJe(books, postJe, { decidedBy: 'new-partner' });
      assert.equal(posted.status, 'accepted_posted');
    } finally {
      books.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('covers CLI text formatting, symlink/oversize scenario guards, and UI error + accept-post flows', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'sa-cli-edge-'));
    const booksPath = makeBooks(dir, 'CLI Edge Co');
    try {
      // Text output paths
      assert.equal((await runCli(['lens-compare', '--books', booksPath])).code, 0);
      assert.equal((await runCli(['sum-report', '--books', booksPath])).code, 2); // no profile yet
      assert.equal((await runCli(['assurance-init', '--books', booksPath])).code, 2); // missing --profile
      assert.equal((await runCli(['assurance-init', '--books', booksPath, '--profile', 'compilation', '--tax-year', '2026'])).code, 0);
      assert.equal((await runCli(['sum-report', '--books', booksPath, '--tax-year', '2026'])).code, 0);

      // Symlink scenario file rejected (FM-031)
      const realScen = join(dir, 'real.json');
      writeFileSync(
        realScen,
        JSON.stringify({
          id: 's1',
          name: 'S1',
          electionKind: 'bonus_depreciation',
          annualDebtServiceCents: '1000',
          totalDebtCents: '5000',
          covenants: {},
        }),
        'utf8',
      );
      assert.equal((await runCli(['covenant-sim', realScen, '--books', booksPath])).code, 0);
      const symScen = join(dir, 'sym.json');
      symlinkSync(realScen, symScen);
      assert.equal((await runCli(['covenant-sim', symScen, '--books', booksPath])).code, 2);

      // UI error paths + unconfigured card + accept flow
      const server = await startSaUiServer({ dir, booksPath });
      try {
        const headers = { 'Content-Type': 'application/json', 'X-Sovereign-CSRF': server.csrfToken };
        server.session.viewDensity = 'cpa';
        // Render /firm with profile + proposed JE + accepted JE
        const pjeRes = await fetch(`${server.url}/api/assurance/proposed-je`, {
          method: 'POST',
          headers,
          body: JSON.stringify({
            engagementYear: 2026,
            date: '2026-12-31',
            memo: 'UI Accept Test',
            rationale: 'Test accept button rendering and posting',
            misstatementKind: 'factual',
            lines: [
              { account: '5000', amountCents: '25000' },
              { account: '2000', amountCents: '-25000' },
            ],
          }),
        });
        assert.equal(pjeRes.status, 201);
        const { proposedJe } = (await pjeRes.json()) as { proposedJe: { id: string } };
        const firmBefore = await (await fetch(`${server.url}/firm`)).text();
        assert.equal(firmBefore.includes(`btn-je-accept-${proposedJe.id}`), true);

        // Invalid decision -> 400; missing JE -> 404; valid accept -> 200
        assert.equal(
          (await fetch(`${server.url}/api/assurance/proposed-je/decide`, {
            method: 'POST',
            headers,
            body: JSON.stringify({ id: proposedJe.id, decision: 'invalid' }),
          })).status,
          400,
        );
        assert.equal(
          (await fetch(`${server.url}/api/assurance/proposed-je/decide`, {
            method: 'POST',
            headers,
            body: JSON.stringify({ id: 'missing-je', decision: 'accept' }),
          })).status,
          404,
        );
        assert.equal(
          (await fetch(`${server.url}/api/assurance/proposed-je/decide`, {
            method: 'POST',
            headers,
            body: JSON.stringify({ id: proposedJe.id, decision: 'accept', decidedBy: 'owner' }),
          })).status,
          200,
        );
        const firmAfter = await (await fetch(`${server.url}/firm`)).text();
        assert.equal(firmAfter.includes('accepted_posted'), true);

        // Invalid float cents on multibook API -> 400
        assert.equal(
          (await fetch(`${server.url}/api/multibook/adjustment`, {
            method: 'POST',
            headers,
            body: JSON.stringify({ debitAccount: '5000', creditAccount: '1000', amountCents: 12.34, rationale: 'bad' }),
          })).status,
          400,
        );
      } finally {
        await server.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('covers uninitialized workspace, malformed JSON, full covenant/adjustment options, and CLI flags for >=90% branch coverage', async () => {
    const emptyDir = mkdtempSync(join(tmpdir(), 'sa-empty-ui-'));
    const booksDir = mkdtempSync(join(tmpdir(), 'sa-full-ui-'));
    const booksPath = makeBooks(booksDir, 'Branch Coverage LLC');
    const emptySrv = await startSaUiServer({ dir: emptyDir });
    const fullSrv = await startSaUiServer({ dir: booksDir, booksPath });
    try {
      const emptyHdrs = { 'Content-Type': 'application/json', 'X-Sovereign-CSRF': emptySrv.csrfToken };
      assert.equal((await fetch(`${emptySrv.url}/api/multibook/compare`)).status, 400);
      assert.equal((await fetch(`${emptySrv.url}/api/multibook/adjustment`, { method: 'POST', headers: emptyHdrs, body: '{}' })).status, 400);
      assert.equal((await fetch(`${emptySrv.url}/api/multibook/covenant`, { method: 'POST', headers: emptyHdrs, body: '{}' })).status, 400);
      assert.equal((await fetch(`${emptySrv.url}/api/assurance/summary`)).status, 400);
      assert.equal((await fetch(`${emptySrv.url}/api/assurance/profile`, { method: 'POST', headers: emptyHdrs, body: '{}' })).status, 400);
      assert.equal((await fetch(`${emptySrv.url}/api/assurance/proposed-je`, { method: 'POST', headers: emptyHdrs, body: '{}' })).status, 400);
      assert.equal((await fetch(`${emptySrv.url}/api/assurance/proposed-je/decide`, { method: 'POST', headers: emptyHdrs, body: '{}' })).status, 400);

      const hdrs = { 'Content-Type': 'application/json', 'X-Sovereign-CSRF': fullSrv.csrfToken };
      // Malformed JSON -> 400
      assert.equal((await fetch(`${fullSrv.url}/api/multibook/adjustment`, { method: 'POST', headers: hdrs, body: '{bad' })).status, 400);
      assert.equal((await fetch(`${fullSrv.url}/api/multibook/covenant`, { method: 'POST', headers: hdrs, body: '{bad' })).status, 400);
      assert.equal((await fetch(`${fullSrv.url}/api/assurance/profile`, { method: 'POST', headers: hdrs, body: '{bad' })).status, 400);
      assert.equal((await fetch(`${fullSrv.url}/api/assurance/proposed-je`, { method: 'POST', headers: hdrs, body: '{bad' })).status, 400);
      assert.equal((await fetch(`${fullSrv.url}/api/assurance/proposed-je/decide`, { method: 'POST', headers: hdrs, body: '{bad' })).status, 400);

      // Summary before profile exists
      const preSum = await fetch(`${fullSrv.url}/api/assurance/summary`);
      assert.equal(preSum.status, 200);
      assert.equal(((await preSum.json()) as { profile: unknown }).profile, null);

      // Render /firm in CPA mode before profile exists
      fullSrv.session.viewDensity = 'cpa';
      const unconfFirm = await (await fetch(`${fullSrv.url}/firm`)).text();
      assert.equal(unconfFirm.includes('Not Configured'), true);

      // Full multibook options + compare with query params + unknown lens error
      assert.equal(
        (await fetch(`${fullSrv.url}/api/multibook/adjustment`, {
          method: 'POST',
          headers: hdrs,
          body: JSON.stringify({
            lensId: 'tax',
            kind: 'depreciation',
            debitAccount: '5000',
            creditAccount: '1500',
            amountCents: '15000',
            rationale: 'Temp diff',
            effectiveDate: '2026-06-15',
            authorityRef: 'IRC-168k',
            reversible: false,
            taxDiffKind: 'temporary',
          }),
        })).status,
        201,
      );
      assert.equal((await fetch(`${fullSrv.url}/api/multibook/compare?asOf=2026-12-31&lenses=book,tax`)).status, 200);
      assert.equal((await fetch(`${fullSrv.url}/api/multibook/compare?lenses=unknown_lens`)).status, 400);

      // Full covenant options + error path
      assert.equal(
        (await fetch(`${fullSrv.url}/api/multibook/covenant`, {
          method: 'POST',
          headers: hdrs,
          body: JSON.stringify({
            id: 'full-cov',
            name: 'Full Cov',
            electionKind: 'section_179',
            annualDebtServiceCents: '100000',
            totalDebtCents: '200000',
            ebitdaAddbacksCents: '50000',
            covenants: { minDscrBps: 12500, maxLeverageBps: 30000, minCurrentRatioBps: 15000, minNetWorthCents: '1000' },
          }),
        })).status,
        200,
      );
      assert.equal(
        (await fetch(`${fullSrv.url}/api/multibook/covenant`, {
          method: 'POST',
          headers: hdrs,
          body: JSON.stringify({ annualDebtServiceCents: 'not-a-number' }),
        })).status,
        400,
      );

      // Assurance error paths + note on decide
      assert.equal(
        (await fetch(`${fullSrv.url}/api/assurance/profile`, {
          method: 'POST',
          headers: hdrs,
          body: JSON.stringify({ kind: 'audit', overallMaterialityCents: '0', performanceMaterialityCents: '0' }),
        })).status,
        400,
      );
      assert.equal(
        (await fetch(`${fullSrv.url}/api/assurance/proposed-je`, {
          method: 'POST',
          headers: hdrs,
          body: JSON.stringify({ memo: 'bad', rationale: 'bad', lines: 'not-array' }),
        })).status,
        400,
      );

      // CLI with explicit --lenses, --as-of, and full scenario JSON with adjustments
      assert.equal((await runCli(['lens-compare', '--books', booksPath, '--lenses', 'book,tax', '--as-of', '2026-12-31'])).code, 0);
      const richScen = join(booksDir, 'rich.json');
      writeFileSync(
        richScen,
        JSON.stringify({
          id: 'rich',
          name: 'Rich Scenario',
          electionKind: 'rd_capitalization',
          annualDebtServiceCents: '100000',
          totalDebtCents: '300000',
          ebitdaAddbacksCents: '50000',
          covenants: { minDscrBps: 12500, maxLeverageBps: 30000, minCurrentRatioBps: 15000, minNetWorthCents: '1000' },
          adjustments: [
            {
              kind: 'capitalization',
              debitAccount: '1500',
              creditAccount: '5000',
              amountCents: '50000',
              rationale: 'IRC 174 R&D cap',
              effectiveDate: '2026-06-01',
              authorityRef: 'IRC-174',
              reversible: true,
            },
          ],
        }),
        'utf8',
      );
      assert.equal((await runCli(['covenant-sim', richScen, '--books', booksPath, '--as-of', '2026-12-31'])).code, 0);
    } finally {
      await emptySrv.close();
      await fullSrv.close();
      rmSync(emptyDir, { recursive: true, force: true });
      rmSync(booksDir, { recursive: true, force: true });
    }
  });
});
