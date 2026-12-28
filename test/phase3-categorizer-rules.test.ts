import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { Books } from '../src/core/index.ts';
import { proposeBankImportRows } from '../src/intake/bank-import-propose.ts';
import { categorizeTransaction } from '../src/rules/categorization.ts';
import { buildBankImportRules, FIXED_ASSET_CAPITALIZATION_CENTS } from '../src/rules/bank-import-rules.ts';
import { applyCoaTemplate } from '../src/templates/coa-templates.ts';
import { tempDir } from './helpers.ts';

function openPayrollBooks(): Books {
  const dir = tempDir();
  const books = Books.create(join(dir, 'books.sqlite'), { name: 'Phase3 Categorizer Co (SYNTHETIC)' });
  books.addActor({ handle: 'alex', kind: 'human', displayName: 'Alex Test' });
  applyCoaTemplate(books, 'sole-prop-schedule-c', 'alex');
  books.renameAccount('6100', 'Payroll / Wages', 'alex');
  books.addAccount({ number: '1500', name: 'Equipment', class: 'A' }, 'alex');
  books.addAccount({ number: '2500', name: 'Loan Payable', class: 'L' }, 'alex');
  return books;
}

function offsetOf(books: Books, proposalId: number): string {
  return books.proposal(proposalId).entry.lines.find((line) => line.account !== '1000')?.account ?? '';
}

describe('phase 3 bank-feed categorizer rules', () => {
  it('matches payroll, owner draws, loan principal, and capitalized equipment without regressing deposits', () => {
    const books = openPayrollBooks();
    try {
      const dir = tempDir();
      const csv = join(dir, 'feed.csv');
      writeFileSync(csv, 'seed\n');
      const src = books.addSource({ path: csv }, 'alex').displayNo;
      const rows = [
        { date: '2026-04-01', description: 'GUSTO PAYROLL', amountCents: -320_000n },
        { date: '2026-04-02', description: 'ADP WAGES', amountCents: -210_000n },
        { date: '2026-04-03', description: 'PAYCHEX PAYROLL', amountCents: -180_000n },
        { date: '2026-04-04', description: 'DIRECT DEPOSIT PAYROLL', amountCents: -150_000n },
        { date: '2026-04-05', description: 'OWNER DRAW', amountCents: -50_000n },
        { date: '2026-04-06', description: 'MEMBER DISTRIBUTION', amountCents: -40_000n },
        { date: '2026-04-07', description: 'OWNER TRANSFER', amountCents: -25_000n },
        { date: '2026-04-08', description: 'TRUCK LOAN PAYMENT', amountCents: -62_500n },
        { date: '2026-04-09', description: 'AUTO LOAN', amountCents: -41_000n },
        { date: '2026-04-10', description: 'SBA LOAN PAYMENT', amountCents: -88_000n },
        { date: '2026-04-11', description: 'NOTE PAYABLE', amountCents: -12_000n },
        { date: '2026-04-12', description: 'DELL SERVER', amountCents: -340_000n },
        { date: '2026-04-13', description: 'EQUIPMENT PURCHASE', amountCents: -275_000n },
        { date: '2026-04-14', description: 'MACHINERY', amountCents: -510_000n },
        { date: '2026-04-15', description: 'VEHICLE PURCHASE', amountCents: -1_800_000n },
        { date: '2026-04-16', description: 'ACH DEPOSIT ACME LLC INV 1042', amountCents: 245_000n },
        { date: '2026-04-17', description: 'ACH DEPOSIT LOAN PROCEEDS', amountCents: 50_000n },
        { date: '2026-04-18', description: 'Office rent March', amountCents: -180_000n },
      ];
      const result = proposeBankImportRows(books, rows, { bankAccount: '1000', sourceNo: src, actor: 'alex' });
      assert.equal(result.proposedIds.length, rows.length);
      const offsets = result.proposedIds.map((id) => offsetOf(books, id));
      assert.deepEqual(offsets.slice(0, 4), ['6100', '6100', '6100', '6100']);
      assert.deepEqual(offsets.slice(4, 7), ['3100', '3100', '3100']);
      assert.deepEqual(offsets.slice(7, 11), ['2500', '2500', '2500', '2500']);
      assert.deepEqual(offsets.slice(11, 15), ['1500', '1500', '1500', '1500']);
      assert.equal(offsets[15], '4000');
      assert.equal(offsets[16], '2500');
      assert.equal(offsets[17], '6110');
    } finally {
      books.close();
    }
  });

  it('does not capitalize equipment below the $2,500 threshold and still matches Gusto via rules API', () => {
    const books = openPayrollBooks();
    try {
      const rules = buildBankImportRules(books, 'alex');
      const cheap = categorizeTransaction({
        date: '2026-04-19',
        description: 'EQUIPMENT PURCHASE',
        amountCents: -(FIXED_ASSET_CAPITALIZATION_CENTS - 1n),
        bankAccount: '1000',
        fallbackOffsetAccount: '6999',
        source: 'S-0001',
        line: 1,
      }, rules);
      assert.equal(cheap.status, 'fallback');
      const gusto = categorizeTransaction({
        date: '2026-04-20',
        description: 'Gusto payroll',
        amountCents: -99_000n,
        bankAccount: '1000',
        fallbackOffsetAccount: '6999',
        source: 'S-0001',
        line: 2,
      }, rules);
      assert.equal(gusto.status, 'matched');
      assert.equal(gusto.allocations[0]?.account, '6100');
    } finally {
      books.close();
    }
  });
});
