import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import {
  AssuranceStore,
  acceptAndPostProposedJe,
  assuranceStorePath,
  createAssuranceProfile,
  createProposedJeRecord,
  evaluateSum,
  passProposedJe,
  recordMaterialityDecisionToKg,
  recordSumConclusionToKg,
  signAssuranceLetter,
  updateProcedureStatus,
} from '../../src/assurance/index.ts';
import { Books } from '../../src/core/books.ts';
import { ClientKnowledgeGraph } from '../../src/kg/index.ts';

function makeAssuranceBooks(): { dir: string; booksPath: string; books: Books } {
  const dir = mkdtempSync(join(tmpdir(), 'sa-ass-test-'));
  const booksPath = join(dir, 'books.sqlite');
  const books = Books.create(booksPath, { name: 'Assurance Client LLC' });
  books.addActor({ handle: 'cpa', kind: 'human', displayName: 'CPA Reviewer' });
  books.addActor({ handle: 'bot', kind: 'agent', displayName: 'Agent' });
  books.addAccount({ number: '1000', name: 'Cash', class: 'A' }, 'cpa');
  books.addAccount({ number: '1200', name: 'Accounts Receivable', class: 'A' }, 'cpa');
  books.addAccount({ number: '2100', name: 'Accrued Liabilities', class: 'L' }, 'cpa');
  books.addAccount({ number: '3000', name: 'Retained Earnings', class: 'E' }, 'cpa');
  books.addAccount({ number: '4000', name: 'Revenue', class: 'R' }, 'cpa');
  books.addAccount({ number: '5000', name: 'Operating Expense', class: 'X' }, 'cpa');
  return { dir, booksPath, books };
}

describe('Assurance Profiles, Proposed JEs & AU-C 450 SUM', () => {
  it('creates tailored AR-C 80 / AR-C 90 / AU-C profiles, tracks procedures/letters, and records to KG', () => {
    const { dir, booksPath, books } = makeAssuranceBooks();
    try {
      const comp = createAssuranceProfile({
        clientId: 'client-a',
        engagementYear: 2026,
        kind: 'compilation',
        materiality: { overallMaterialityCents: 1_000_000n, performanceMaterialityCents: 750_000n, trivialThresholdCents: 50_000n },
      });
      assert.equal(comp.standardCode, 'AR-C 80');
      assert.equal(comp.letters.find((l) => l.kind === 'representation')?.required, false);

      const rev = createAssuranceProfile({
        clientId: 'client-a',
        engagementYear: 2026,
        kind: 'review',
        materiality: { overallMaterialityCents: 1_000_000n, performanceMaterialityCents: 750_000n, trivialThresholdCents: 50_000n },
      });
      assert.equal(rev.standardCode, 'AR-C 90');

      let audit = createAssuranceProfile({
        clientId: 'client-a',
        engagementYear: 2026,
        kind: 'audit',
        materiality: { overallMaterialityCents: 1_000_000n, performanceMaterialityCents: 750_000n, trivialThresholdCents: 50_000n },
      });
      assert.equal(audit.standardCode, 'AU-C');
      assert.ok(audit.procedures.length >= 6);

      audit = updateProcedureStatus(audit, 'aud-1', { status: 'completed', actor: 'cpa', notes: 'Signed' });
      assert.equal(audit.procedures.find((p) => p.id === 'aud-1')?.status, 'completed');
      audit = signAssuranceLetter(audit, 'representation', 'cpa');
      assert.equal(audit.letters.find((l) => l.kind === 'representation')?.status, 'signed');

      const store = AssuranceStore.open(booksPath);
      store.saveProfile(audit);
      const reloaded = store.getProfile(2026);
      assert.equal(reloaded?.standardCode, 'AU-C');
      assert.equal(reloaded?.materiality.overallMaterialityCents, 1_000_000n);

      const kg = ClientKnowledgeGraph.open(booksPath);
      recordMaterialityDecisionToKg(kg, audit, 'cpa');
      assert.ok(kg.search('AU-C').length >= 1);
      kg.close();
      store.close();
    } finally {
      books.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('posts accepted proposed JEs idempotently (no double-posting) and rolls passed JEs into AU-C 450 SUM', () => {
    const { dir, booksPath, books } = makeAssuranceBooks();
    try {
      const store = AssuranceStore.open(booksPath);
      const profile = createAssuranceProfile({
        clientId: 'client-a',
        engagementYear: 2026,
        kind: 'audit',
        materiality: {
          overallMaterialityCents: 1_000_000n,
          performanceMaterialityCents: 750_000n,
          trivialThresholdCents: 50_000n,
        },
      });
      store.saveProfile(profile);

      // 1. Accepted JE -> posted once, idempotent on second call (FM-024)
      const je1 = createProposedJeRecord({
        id: 'pje-accept',
        engagementYear: 2026,
        date: '2026-12-31',
        memo: 'Accrue year-end utilities',
        rationale: 'Invoice received Jan 2027 for Dec 2026 service',
        misstatementKind: 'factual',
        lines: [
          { account: '5000', amountCents: 300_000n },
          { account: '2100', amountCents: -300_000n },
        ],
        proposedBy: 'cpa',
      });
      const posted1 = acceptAndPostProposedJe(books, je1, { decidedBy: 'cpa' });
      const posted2 = acceptAndPostProposedJe(books, posted1, { decidedBy: 'cpa' });
      assert.equal(posted1.status, 'accepted_posted');
      assert.equal(posted1.postedEntryNumber, posted2.postedEntryNumber);
      assert.equal(books.status().entries, 1);
      store.saveProposedJe(posted1);

      // Cannot pass an already posted JE
      assert.throws(() => passProposedJe(posted1, { decidedBy: 'cpa' }), /already posted/);

      // 2. Trivial passed JE (< 50_000n) -> omitted from SUM totals
      const jeTrivial = passProposedJe(
        createProposedJeRecord({
          id: 'pje-triv',
          engagementYear: 2026,
          date: '2026-12-31',
          memo: 'Tiny rounding variance',
          rationale: 'Immaterial bank fee timing',
          misstatementKind: 'factual',
          lines: [
            { account: '5000', amountCents: 10_000n },
            { account: '2100', amountCents: -10_000n },
          ],
          proposedBy: 'cpa',
        }),
        { decidedBy: 'cpa' },
      );
      store.saveProposedJe(jeTrivial);

      // 3. Passed JE where Rollover (-600k) < 1M overall, but Iron-Curtain (-600k + -500k carryover = -1.1M) BREACHES overall!
      const jeIron = passProposedJe(
        createProposedJeRecord({
          id: 'pje-iron',
          engagementYear: 2026,
          date: '2026-12-31',
          memo: 'Unaccrued warranty reserve',
          rationale: 'Cumulative under-accrual spanning prior year',
          misstatementKind: 'judgmental',
          priorPeriodCarryoverCents: -500_000n,
          lines: [
            { account: '5000', amountCents: 600_000n },
            { account: '2100', amountCents: -600_000n },
          ],
          proposedBy: 'cpa',
        }),
        { decidedBy: 'cpa' },
      );
      store.saveProposedJe(jeIron);

      const sum = evaluateSum(books, profile, store.listProposedJes(2026));
      assert.equal(sum.omittedTrivialCount, 1);
      assert.equal(sum.items.length, 1);
      assert.equal(sum.rolloverTotalIncomeCents, -600_000n);
      assert.equal(sum.ironCurtainTotalIncomeCents, -1_100_000n);
      assert.equal(sum.rolloverBreachesOverall, false);
      assert.equal(sum.ironCurtainBreachesOverall, true);
      assert.equal(sum.conclusion, 'material_breach');

      const kg = ClientKnowledgeGraph.open(booksPath);
      recordSumConclusionToKg(kg, sum, 'cpa');
      assert.ok(kg.search('MATERIAL BREACH').length >= 1);
      kg.close();
      store.close();
    } finally {
      books.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('rejects invalid materiality thresholds, unbalanced JEs, agent approvers, and symlinks', () => {
    const { dir, books } = makeAssuranceBooks();
    try {
      // Zero / negative materiality
      assert.throws(
        () =>
          createAssuranceProfile({
            clientId: 'c1',
            engagementYear: 2026,
            kind: 'audit',
            materiality: { overallMaterialityCents: 0n, performanceMaterialityCents: 100n, trivialThresholdCents: 0n },
          }),
        /overallMaterialityCents must be > 0/,
      );
      assert.throws(
        () =>
          createAssuranceProfile({
            clientId: 'c1',
            engagementYear: 2026,
            kind: 'audit',
            materiality: { overallMaterialityCents: 100n, performanceMaterialityCents: 200n, trivialThresholdCents: 0n },
          }),
        /cannot exceed overallMaterialityCents/,
      );
      assert.throws(
        () =>
          createAssuranceProfile({
            clientId: 'c1',
            engagementYear: 2026,
            kind: 'audit',
            materiality: { overallMaterialityCents: 1000n, performanceMaterialityCents: 500n, trivialThresholdCents: 600n },
          }),
        /cannot exceed performanceMaterialityCents/,
      );

      // Unbalanced proposed JE
      assert.throws(
        () =>
          createProposedJeRecord({
            engagementYear: 2026,
            date: '2026-12-31',
            memo: 'Unbalanced',
            rationale: 'Bad',
            misstatementKind: 'factual',
            lines: [
              { account: '5000', amountCents: 500n },
              { account: '2100', amountCents: -400n },
            ],
            proposedBy: 'cpa',
          }),
        /do not balance/,
      );

      // Agent cannot approve & post
      const validJe = createProposedJeRecord({
        engagementYear: 2026,
        date: '2026-12-31',
        memo: 'Valid',
        rationale: 'Test',
        misstatementKind: 'projected',
        lines: [
          { account: '5000', amountCents: 500n },
          { account: '2100', amountCents: -500n },
        ],
        proposedBy: 'cpa',
      });
      assert.throws(() => acceptAndPostProposedJe(books, validJe, { decidedBy: 'bot' }), /human actor/);

      // FM-031 symlink rejection
      const symBooks = join(dir, 'sym.sqlite');
      const target = join(dir, 'real.txt');
      writeFileSync(target, 'x', 'utf8');
      symlinkSync(target, assuranceStorePath(symBooks));
      assert.throws(() => AssuranceStore.open(symBooks), /symlink/);
    } finally {
      books.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
