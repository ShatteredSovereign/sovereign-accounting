import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { main, type Io } from '../../src/cli/main.ts';
import { Books } from '../../src/core/books.ts';
import { buildBookToTaxBridge, buildIncomeStatement, buildSixColumnTrialBalance } from '../../src/core/financial-statements.ts';
import { buildTaxHandoffContract, verifyTaxHandoffIntegrity } from '../../src/export/index.ts';
import {
  buildProformaPackage,
  evaluateEntityChecklist,
  generateClientOrganizer,
  getChecklistTemplate,
  listChecklistEntityTypes,
  recordChecklistSignoff,
  renderOrganizerHtml,
  renderOrganizerMarkdown,
  summarizeOrganizerStatus,
  toTaxHandoffChecklistSummary,
  updateOrganizerDocumentStatus,
  verifyChecklistBinderIntegrity,
  verifyOrganizerIntegrity,
} from '../../src/firm/index.ts';

const dirs: string[] = [];
function makeTmp(): string {
  const d = mkdtempSync(join(tmpdir(), 'sa-org-chk-'));
  dirs.push(d);
  return d;
}

afterEach(() => {
  while (dirs.length > 0) {
    const d = dirs.pop();
    if (d !== undefined) rmSync(d, { recursive: true, force: true });
  }
});

function captureIo(): { io: Io; out: string[]; err: string[] } {
  const out: string[] = [];
  const err: string[] = [];
  return {
    out,
    err,
    io: {
      out: (s) => out.push(s),
      err: (s) => err.push(s),
      interactive: false,
      prompt: () => Promise.resolve(''),
    },
  };
}

function makeSampleProforma(clientName = 'Bayou Craft LLC') {
  return buildProformaPackage({
    clientId: 'bayou-craft',
    clientName,
    tier: 'firm',
    priorYear: 2025,
    generatedAt: '2026-01-10T00:00:00Z',
    booksHeadHash: 'a'.repeat(64),
    accounts: [
      { account: '1000', name: 'Checking', class: 'A', priorBalanceCents: 250_000n, fsGroup: 'Cash', taxLine: 'L-1', leadSheetRef: 'A-1' },
    ],
    payerShells: [
      { id: 'P-1', kind: '1099-NEC', payerName: 'Gulf Seafood <Co>', tinLast4: '4321', priorAmountCents: 120_000n, expectedInCurrentYear: true },
      { id: 'P-2', kind: '1099-B', payerName: 'Fidelity Brokerage', tinLast4: null, priorAmountCents: 50_000n, expectedInCurrentYear: true },
    ],
    recurringAjeTemplates: [],
    carryforwardSchedules: [
      { scheduleId: 'CF-1', kind: 'capital-loss', description: '2025 Schedule D carryover', priorEndingCents: 150_000n },
    ],
    leadSheets: [],
  });
}

function seedScorpBooks(dir: string): { books: Books; booksPath: string } {
  const booksPath = join(dir, 'books.sqlite');
  const books = Books.create(booksPath, { name: 'Sovereign S-Corp' });
  books.addActor({ handle: 'tyler', kind: 'human', displayName: 'Tyler Tolbert' });
  books.addAccount({ number: '1000', name: 'Checking', class: 'A' }, 'tyler');
  books.addAccount({ number: '1500', name: 'Computer Equipment', class: 'A' }, 'tyler');
  books.addAccount({ number: '3200', name: 'Shareholder Distributions', class: 'E' }, 'tyler');
  books.addAccount({ number: '4000', name: 'Consulting Revenue', class: 'R' }, 'tyler');
  books.addAccount({ number: '5100', name: 'Software R&D Engineering', class: 'X' }, 'tyler');

  const srcFile = join(dir, 'activity.csv');
  writeFileSync(srcFile, 'date,desc,amt\n2026-03-01,Activity,1000.00\n');
  const src = books.addSource({ path: srcFile }, 'tyler');

  const p = books.propose(
    {
      date: '2026-03-01',
      kind: 'book',
      memo: 'S-Corp activity',
      lines: [
        { account: '1000', amountCents: 200_000n },
        { account: '1500', amountCents: 150_000n },
        { account: '3200', amountCents: 50_000n },
        { account: '5100', amountCents: 300_000n },
        { account: '4000', amountCents: -700_000n },
      ],
      cites: [{ source: src.displayNo, line: 2, quote: '2026-03-01,Activity,1000.00' }],
    },
    'tyler',
  );
  books.sign({ subject: `proposal:${p.id}`, role: 'approver', statement: 'ok', contentHash: p.contentHash }, 'tyler');
  books.post(p.id, 'tyler');
  return { books, booksPath };
}

describe('Proforma-driven Annual Client Organizer (sovereign.client-organizer.v1)', () => {
  it('auto-populates from proforma, tracks status, and escapes XSS in HTML/Markdown output', () => {
    const proforma = makeSampleProforma('Evil <script>alert(1)</script> Co');
    const org = generateClientOrganizer(proforma, { taxYear: 2026, generatedAt: '2026-12-25T20:00:00Z' });
    assert.equal(verifyOrganizerIntegrity(org), true);
    assert.equal(org.documents.length, 3);
    assert.equal(org.questions.length, 5);

    const s0 = summarizeOrganizerStatus(org);
    assert.equal(s0.missingDocs, 3);
    assert.equal(s0.readyForPrep, false);

    const org2 = updateOrganizerDocumentStatus(org, {
      docId: 'DOC-001',
      status: 'received',
      notes: 'Uploaded PDF',
      receivedAt: '2026-12-25T21:00:00Z',
    });
    const org3 = updateOrganizerDocumentStatus(org2, { docId: 'DOC-002', status: 'not-applicable' });
    assert.equal(verifyOrganizerIntegrity(org3), true);
    const s1 = summarizeOrganizerStatus(org3);
    assert.equal(s1.receivedDocs, 1);
    assert.equal(s1.naDocs, 1);
    assert.equal(s1.missingDocs, 1);

    // XSS escaping in HTML renderer
    const html = renderOrganizerHtml(org3);
    assert.equal(html.includes('<script>'), false);
    assert.equal(html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'), true);
    const md = renderOrganizerMarkdown(org3);
    assert.equal(md.includes('2026 Annual Client Organizer'), true);
    assert.equal(md.includes('DOC-001'), true);

    // Rejects tampered proforma and unknown document IDs
    const badProforma = { ...proforma, clientName: 'Tampered' };
    assert.throws(() => generateClientOrganizer(badProforma), /integrity/);
    assert.throws(() => updateOrganizerDocumentStatus(org, { docId: 'DOC-999', status: 'received' }), /not found/);
  });
});

describe('Built-in Entity Engagement, Credits & Elections Checklists (sovereign.checklists.v1)', () => {
  it('supports all 5 entity types, evaluates deterministic ledger triggers, records sign-offs, and feeds tax-handoff.v1', () => {
    const types = listChecklistEntityTypes();
    assert.deepEqual(types, [
      'personal-1040',
      'sole-prop-schedule-c',
      'partnership-1065',
      's-corp-1120s',
      'c-corp-1120',
    ]);
    for (const t of types) {
      assert.equal(getChecklistTemplate(t).length >= 4, true);
    }
    assert.throws(() => getChecklistTemplate('unknown-entity'), /unknown checklist entity type/);

    const dir = makeTmp();
    const { books } = seedScorpBooks(dir);
    try {
      const binder = evaluateEntityChecklist(books, 's-corp-1120s', {
        taxYear: 2026,
        evaluatedAt: '2026-12-25T20:00:00Z',
      });
      assert.equal(verifyChecklistBinderIntegrity(binder), true);

      const byId = new Map(binder.items.map((i) => [i.id, i]));
      assert.equal(byId.get('ELEC-QBI')?.triggered, true);
      assert.equal(byId.get('ELEC-179')?.triggered, true);
      assert.equal(byId.get('COMP-SCORP')?.triggered, true);
      assert.equal(byId.get('CRED-RD')?.triggered, true);

      const signed1 = recordChecklistSignoff(binder, {
        itemId: 'COMP-SCORP',
        answer: 'yes',
        actor: 'tyler',
        role: 'preparer',
        notes: 'W-2 reasonable comp memo attached',
        signedAt: '2026-12-25T20:10:00Z',
      });
      const signed2 = recordChecklistSignoff(signed1, {
        itemId: 'COMP-SCORP',
        answer: 'yes',
        actor: 'camus',
        role: 'reviewer',
        signedAt: '2026-12-25T20:20:00Z',
      });
      assert.equal(verifyChecklistBinderIntegrity(signed2), true);
      const compItem = signed2.items.find((i) => i.id === 'COMP-SCORP');
      assert.equal(compItem?.preparer, 'tyler');
      assert.equal(compItem?.reviewer, 'camus');

      // Carries cleanly into sovereign.tax-handoff.v1
      const tb = books.trialBalance();
      const handoff = buildTaxHandoffContract({
        tier: 'firm',
        entity: { name: 'Sovereign S-Corp' },
        taxYear: 2026,
        generatedAt: '2026-12-25T20:30:00Z',
        booksHeadHash: books.status().head.hash,
        sixColumnTrialBalance: buildSixColumnTrialBalance(tb, []),
        bookToTaxBridge: buildBookToTaxBridge(buildIncomeStatement(tb).netIncomeCents, []),
        taxLineMappings: [],
        vendor1099Summary: [],
        sourceProvenance: [],
        checklistSignoffs: toTaxHandoffChecklistSummary(signed2),
      });
      assert.equal(verifyTaxHandoffIntegrity(handoff), true);
      assert.equal(handoff.checklistSignoffs?.length, signed2.items.length);

      assert.throws(
        () => recordChecklistSignoff(binder, { itemId: 'BAD-ID', answer: 'yes', actor: 'tyler', role: 'preparer' }),
        /not found/,
      );
    } finally {
      books.close();
    }
  });

  it('runs sa organizer and sa checklists CLI subcommands end-to-end', async () => {
    const dir = makeTmp();
    const { books, booksPath } = seedScorpBooks(dir);
    books.close();

    const pfPath = join(dir, 'proforma.json');
    writeFileSync(pfPath, JSON.stringify(makeSampleProforma()));
    const orgJson = join(dir, 'org.json');
    const orgHtml = join(dir, 'org.html');
    const orgMd = join(dir, 'org.md');

    const c1 = captureIo();
    assert.equal(await main(['organizer', 'generate', pfPath, '--out', orgJson, '--tax-year', '2026'], c1.io), 0);
    const c2 = captureIo();
    assert.equal(await main(['organizer', 'generate', pfPath, '--out', orgHtml, '--format', 'html'], c2.io), 0);
    const c3 = captureIo();
    assert.equal(await main(['organizer', 'generate', pfPath, '--out', orgMd, '--format', 'md'], c3.io), 0);
    assert.equal(readFileSync(orgHtml, 'utf8').includes('<!doctype html>'), true);

    const cStatus = captureIo();
    assert.equal(await main(['organizer', 'status', orgJson], cStatus.io), 0);
    assert.equal(cStatus.out.join('\n').includes('0/3 docs received'), true);

    const cList = captureIo();
    assert.equal(await main(['checklists', 'list'], cList.io), 0);
    assert.equal(cList.out.join('\n').includes('s-corp-1120s'), true);

    const cListEnt = captureIo();
    assert.equal(await main(['checklists', 'list', '--entity', 's-corp-1120s'], cListEnt.io), 0);
    assert.equal(cListEnt.out.join('\n').includes('ELEC-QBI'), true);

    const binderPath = join(dir, 'binder.json');
    const cEval = captureIo();
    assert.equal(
      await main(['checklists', 'evaluate', '--entity', 's-corp-1120s', '--out', binderPath, '--books', booksPath], cEval.io),
      0,
    );
    assert.equal(cEval.out.join('\n').includes('COMP-SCORP'), true);

    const cSign = captureIo();
    assert.equal(
      await main(
        ['checklists', 'signoff', binderPath, '--item', 'COMP-SCORP', '--answer', 'yes', '--as', 'tyler', '--role', 'preparer'],
        cSign.io,
      ),
      0,
    );
    assert.equal(cSign.out.join('\n').includes('Signed off COMP-SCORP'), true);

    // Symlink refused by organizer status (FM-031)
    const linkOrg = join(dir, 'link-org.json');
    symlinkSync(orgJson, linkOrg);
    const cSym = captureIo();
    assert.equal(await main(['organizer', 'status', linkOrg], cSym.io), 2);
  });
});
