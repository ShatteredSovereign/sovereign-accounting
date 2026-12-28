import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { Books } from '../src/core/index.ts';
import { applyCoaTemplate } from '../src/templates/coa-templates.ts';
import {
  bankTxnContentKey,
  collectExistingBankTxnKeys,
  descriptionFromProposalMemo,
  duplicateSkipWarning,
  normalizeBankDescription,
} from '../src/intake/bank-fingerprint.ts';
import { proposeBankImportRows } from '../src/intake/bank-import-propose.ts';
import { recodeProposalCategory } from '../src/recode/proposal-category.ts';
import { importUploadedFile } from '../src/ui/api-import.ts';
import { startSaUiServer } from '../src/ui/server.ts';
import { tempDir } from './helpers.ts';
import { join } from 'node:path';
import { writeFileSync } from 'node:fs';

const ROWS = [
  { date: '2026-03-01', description: 'Opening owner capital deposit', amountCents: 1_000_000n },
  { date: '2026-03-02', description: 'Client payment Invoice 104', amountCents: 250_000n },
  { date: '2026-03-03', description: 'Office rent March', amountCents: -180_000n },
  { date: '2026-03-04', description: 'City electric utilities', amountCents: -12_345n },
  { date: '2026-03-05', description: 'Staples office supplies', amountCents: -4_321n },
  { date: '2026-03-06', description: 'Cloud hosting SaaS subscription', amountCents: -8_900n },
] as const;

function csvOf(rows: typeof ROWS): string {
  return ['date,description,amount', ...rows.map((r) => `${r.date},${r.description},${(Number(r.amountCents) / 100).toFixed(2)}`)].join('\n');
}

function ofxOf(rows: typeof ROWS, prefix: string): string {
  const body = rows.map((r, i) => [
    '<STMTTRN>',
    `<TRNTYPE>${r.amountCents < 0n ? 'DEBIT' : 'CREDIT'}`,
    `<DTPOSTED>${r.date.replaceAll('-', '')}`,
    `<TRNAMT>${(Number(r.amountCents) / 100).toFixed(2)}`,
    `<FITID>${prefix}-${String(i + 1)}`,
    `<NAME>${r.description}`,
    '</STMTTRN>',
  ].join('\n')).join('\n');
  return `OFXHEADER:100\nDATA:OFXSGML\n<OFX><BANKMSGSRSV1><STMTTRNRS><STMTRS><BANKTRANLIST>\n${body}\n</BANKTRANLIST></STMTRS></STMTTRNRS></BANKMSGSRSV1></OFX>`;
}

function openBusinessBooks(): { books: Books; dir: string; path: string } {
  const dir = tempDir();
  const path = join(dir, 'books.sqlite');
  const books = Books.create(path, { name: 'Dedupe Co (SYNTHETIC)' });
  books.addActor({ handle: 'alex', kind: 'human', displayName: 'Alex Test' });
  applyCoaTemplate(books, 'sole-prop-schedule-c', 'alex');
  return { books, dir, path };
}

function offsetOf(books: Books, proposalId: number): string {
  const prop = books.proposal(proposalId);
  return prop.entry.lines.find((l) => l.account !== '1000')?.account ?? '';
}

describe('bank import fingerprints, duplicate skipping, and categorization', () => {
  it('normalizes descriptions and builds a stable content fingerprint', () => {
    assert.equal(normalizeBankDescription('  Client  Payment!! '), 'client payment');
    assert.equal(descriptionFromProposalMemo('Opening owner capital deposit [rule:equity-opening]'), 'Opening owner capital deposit');
    assert.equal(normalizeBankDescription('Opening owner capital deposit [rule:equity-opening]'), 'opening owner capital deposit');
    const key = bankTxnContentKey({
      date: '2026-03-01',
      amountCents: 100n,
      description: 'Opening Deposit',
      account: '1000',
    });
    assert.equal(key, '2026-03-01|100|opening deposit|1000');
    assert.equal(duplicateSkipWarning(0), null);
    assert.equal(duplicateSkipWarning(1), 'Skipped 1 duplicate transaction already in queue/ledger');
    assert.match(duplicateSkipWarning(6) ?? '', /Skipped 6 duplicate transactions/);
  });

  it('auto-categorizes opening capital, revenue, rent, utilities, office, and software', () => {
    const { books } = openBusinessBooks();
    try {
      const src = books.addSource({ path: writeTempCsv(csvOf(ROWS)) }, 'alex').displayNo;
      const result = proposeBankImportRows(books, [...ROWS], {
        bankAccount: '1000', sourceNo: src, actor: 'alex', profile: 'generic',
      });
      assert.equal(result.proposedIds.length, 6);
      assert.equal(result.skippedDuplicateCount, 0);
      const offsets = result.proposedIds.map((id) => offsetOf(books, id));
      assert.equal(offsets[0], '3000');
      assert.equal(offsets[1], '4000');
      assert.notEqual(offsets[0], '6999');
      assert.ok(books.accounts().some((a) => a.number === offsets[2] && /rent/i.test(a.name)));
      assert.ok(books.accounts().some((a) => a.number === offsets[3] && /utilit/i.test(a.name)));
      assert.ok(books.accounts().some((a) => a.number === offsets[4] && /supplies/i.test(a.name)));
      assert.ok(books.accounts().some((a) => a.number === offsets[5] && /software|subscription/i.test(a.name)));
    } finally {
      books.close();
    }
  });

  it('skips CSV then OFX then QBO re-imports of the same six transactions', () => {
    const { books } = openBusinessBooks();
    try {
      const csvSrc = books.addSource({ path: writeTempCsv(csvOf(ROWS)) }, 'alex').displayNo;
      const first = proposeBankImportRows(books, [...ROWS], { bankAccount: '1000', sourceNo: csvSrc, actor: 'alex' });
      assert.equal(first.proposedIds.length, 6);
      const ofxRows = ROWS.map((r, i) => ({ ...r, fitId: `OFX-${String(i + 1)}` }));
      const second = proposeBankImportRows(books, ofxRows, { bankAccount: '1000', sourceNo: csvSrc, actor: 'alex', profile: 'ofx' });
      assert.equal(second.proposedIds.length, 0);
      assert.equal(second.skippedDuplicateCount, 6);
      assert.match(second.warning ?? '', /Skipped 6 duplicate transactions already in queue\/ledger/);
      const qboRows = ROWS.map((r, i) => ({ ...r, fitId: `QBO-${String(i + 1)}` }));
      const third = proposeBankImportRows(books, qboRows, { bankAccount: '1000', sourceNo: csvSrc, actor: 'alex', profile: 'ofx' });
      assert.equal(third.proposedIds.length, 0);
      assert.equal(third.skippedDuplicateCount, 6);
      assert.equal(books.proposals('open').length, 6);
      assert.ok(collectExistingBankTxnKeys(books, '1000').size >= 6);
      for (const prop of books.proposals('open')) {
        const actor = 'alex';
        const subj = books.subject(`proposal:${String(prop.id)}`);
        books.sign({ subject: subj.ref, role: 'approver', statement: 'Approved in test', contentHash: subj.contentHash }, actor);
        books.post(prop.id, actor);
      }
      const afterPost = proposeBankImportRows(books, [...ROWS], { bankAccount: '1000', sourceNo: csvSrc, actor: 'alex' });
      assert.equal(afterPost.proposedIds.length, 0);
      assert.equal(afterPost.skippedDuplicateCount, 6);
    } finally {
      books.close();
    }
  });

  it('falls back to 6999 when no category rule matches and recodes the category inline', () => {
    const { books } = openBusinessBooks();
    try {
      const src = books.addSource({ path: writeTempCsv('date,description,amount\n2026-03-07,Mystery vendor,-10.00\n') }, 'alex').displayNo;
      const result = proposeBankImportRows(books, [{ date: '2026-03-07', description: 'Mystery vendor', amountCents: -1000n }], {
        bankAccount: '1000', sourceNo: src, actor: 'alex',
      });
      const id = result.proposedIds[0];
      assert.equal(offsetOf(books, id!), '6999');
      const recoded = recodeProposalCategory(books, { proposalId: id!, targetAccount: '6100', by: 'alex' });
      assert.equal(books.proposal(recoded.replacementProposalId).postedAs, null);
      assert.equal(offsetOf(books, recoded.replacementProposalId), '6100');
    } finally {
      books.close();
    }
  });

  it('imports CSV/OFX/QBO through the UI API without triple-counting', async () => {
    const workDir = tempDir();
    const dataDir = tempDir();
    const srv = await startSaUiServer({ dir: workDir, dataDir, port: 0 });
    try {
      await fetch(`${srv.url}/api/terms/accept`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Sovereign-CSRF': srv.csrfToken },
        body: JSON.stringify({ accepted: true, acceptedBy: 'Owner' }),
      });
      const setup = await fetch(`${srv.url}/api/setup`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Sovereign-CSRF': srv.csrfToken },
        body: JSON.stringify({ tier: 'business', name: 'Live Books', templateId: 'sole-prop-schedule-c', ownerHandle: 'owner', ownerName: 'Owner' }),
      });
      assert.equal(setup.status, 201);
      const post = async (filename: string, content: string) => {
        const res = await fetch(`${srv.url}/api/import`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Sovereign-CSRF': srv.csrfToken },
          body: JSON.stringify({ filename, content, bankAccount: '1000' }),
        });
        return { status: res.status, data: await res.json() as Record<string, unknown> };
      };
      const csv = await post('bank.csv', csvOf(ROWS));
      assert.equal(csv.status, 201);
      assert.equal(csv.data['proposedCount'], 6);
      const ofx = await post('bank.ofx', ofxOf(ROWS, 'OFX'));
      assert.equal(ofx.data['proposedCount'], 0);
      assert.equal(ofx.data['skippedDuplicateCount'], 6);
      assert.match(String(ofx.data['warning']), /Skipped 6 duplicate/);
      const qbo = await post('bank.qbo', ofxOf(ROWS, 'QBO'));
      assert.equal(qbo.data['skippedDuplicateCount'], 6);
      const txPage = await (await fetch(`${srv.url}/transactions`)).text();
      assert.match(txPage, /Skipped 6 duplicate transactions already in queue\/ledger/);
      assert.match(txPage, /proposal-category-/);
      const reports = await (await fetch(`${srv.url}/reports`)).text();
      assert.match(reports, /Trial Balance/);
    } finally {
      await srv.close();
    }
  });
});

function writeTempCsv(text: string): string {
  const dir = tempDir();
  const path = join(dir, 'statement.csv');
  writeFileSync(path, text);
  return path;
}

describe('importUploadedFile trial-balance and pdf branches', () => {
  it('keeps trial-balance CSV on the migration path', () => {
    const { books, path } = openBusinessBooks();
    try {
      const tb = 'account,name,debit,credit\n1000,Cash,10.00,0.00\n3000,Equity,0.00,10.00\n';
      const result = importUploadedFile(books, {
        rootDir: tempDir(),
        filename: 'tb.csv',
        rawBytes: Buffer.from(tb, 'utf8'),
        bankAccount: '1000',
        kind: 'trial-balance',
        booksPath: path,
      });
      assert.equal((result as { format: string }).format, 'trial-balance');
    } finally {
      books.close();
    }
  });
});
