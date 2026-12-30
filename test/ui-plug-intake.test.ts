import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Books } from '../src/core/index.ts';
import { importUploadedFile } from '../src/ui/api-import.ts';
import { renderTransactionsScreen } from '../src/ui/screens/transactions.ts';
import { createWorkspaceSession } from '../src/ui/workspace-state.ts';

function minimalCardPdf(): Buffer {
  const text = [
    'CHASE INK BUSINESS CREDIT CARD STATEMENT',
    'Statement Closing Date: 2025-12-18',
    'Positive = Charge; Negative = Payment',
    '2025-12-01 GRAINGER INDUSTRIAL SUPPLY 412.50',
    '2025-12-10 PAYMENT THANK YOU - AUTOPAY -412.50',
  ].join(') Tj T* (');
  const stream = `BT /F1 10 Tf 72 720 Td 12 TL (${text}) Tj ET`;
  const objs = [
    '1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj',
    '2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj',
    '3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R >> endobj',
    `4 0 obj << /Length ${Buffer.byteLength(stream, 'utf8')} >> stream\n${stream}\nendstream endobj`,
  ];
  let pdf = '%PDF-1.4\n';
  const offsets: number[] = [];
  for (const o of objs) {
    offsets.push(Buffer.byteLength(pdf, 'utf8'));
    pdf += o + '\n';
  }
  const xref = Buffer.byteLength(pdf, 'utf8');
  pdf += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
  for (const off of offsets) pdf += `${String(off).padStart(10, '0')} 00000 n \n`;
  pdf += `trailer << /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(pdf, 'utf8');
}

describe('UI multi-account import & PDF card statement intake', () => {
  it('lists asset and liability accounts in import-account-select and imports PDF card statements', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'sa-ui-plug-'));
    try {
      const booksPath = join(dir, 'books.sqlite');
      const books = Books.create(booksPath, { name: 'PLUG Test Co' });
      books.addActor({ handle: 'owner', kind: 'human', displayName: 'Owner' }, 'system');
      books.addAccount({ number: '1000', name: 'Operating Checking', class: 'A' }, 'owner');
      books.addAccount({ number: '2100', name: 'Chase Ink *5290', class: 'L' }, 'owner');
      books.addAccount({ number: '5000', name: 'General Expenses', class: 'E' }, 'owner');

      const session = createWorkspaceSession(dir, booksPath);
      const html = renderTransactionsScreen(session, books);
      assert.match(html, /value="1000"/);
      assert.match(html, /value="2100"/);
      assert.ok(html.includes('Chase Ink *5290 (2100)'));

      const imported = await importUploadedFile(books, {
        rootDir: dir,
        filename: 'chase_ink_dec2025.pdf',
        rawBytes: minimalCardPdf(),
        bankAccount: '2100',
        kind: 'auto',
        booksPath,
      });
      assert.equal(imported.format, 'pdf');
      assert.equal(imported.proposedIds.length, 2);
      books.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
