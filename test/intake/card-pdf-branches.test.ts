import { strict as assert } from 'node:assert';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { Books } from '../../src/core/index.ts';
import { main, type Io } from '../../src/cli/main.ts';
import {
  classifyPaymentRail,
  evaluate1099DivAep,
  evaluate1099FromPayments,
} from '../../src/core/index.ts';
import {
  detectCardStatementProfile,
  intake,
  looksLikeCardStatement,
  parseCardStatementText,
  readCardPdfStatement,
  splitRowsByTaxYear,
} from '../../src/intake/index.ts';
import { identityChecks, prepareStatementRows } from '../../src/intake/statement-rows.ts';
import { counterClock, tempDir } from '../helpers.ts';

function pdfWith(lines: readonly string[]): Uint8Array {
  const ops = lines.map((l) => `(${l.replaceAll('(', '\\(').replaceAll(')', '\\)')}) Tj`).join('\n');
  return new TextEncoder().encode(`%PDF-1.4\n1 0 obj\n<< /Length ${String(ops.length)} >>\nstream\n${ops}\nendstream\nendobj\n%%EOF\n`);
}

const FAKE_PDFTOTEXT_LINES = [
  'UMPQUA BANK VISA',
  'Closing Date: 01/12/2026',
  '01/05/2026 01/06/2026 SYNTHETIC FUEL 42.00',
] as const;

function windowsCsc(): string {
  const windir = process.env['SystemRoot'] ?? 'C:\\Windows';
  const candidates = [
    join(windir, 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe'),
    join(windir, 'Microsoft.NET', 'Framework', 'v4.0.30319', 'csc.exe'),
  ];
  const found = candidates.find((path) => existsSync(path));
  assert.ok(found, 'csc.exe is required to build the Windows pdftotext fixture');
  return found;
}

function installFakePdftotext(bin: string): void {
  if (process.platform !== 'win32') {
    const script = join(bin, 'pdftotext');
    const body = FAKE_PDFTOTEXT_LINES.map((line) => `echo "${line}"`).join('\n');
    writeFileSync(script, `#!/bin/sh\n${body}\n`);
    chmodSync(script, 0o755);
    return;
  }
  const source = join(bin, 'pdftotext.cs');
  const writes = FAKE_PDFTOTEXT_LINES.map((line) => `    Console.WriteLine("${line}");`).join('\r\n');
  writeFileSync(source, `using System;\r\nclass Pdftotext {\r\n  static void Main() {\r\n${writes}\r\n  }\r\n}\r\n`);
  const compiled = spawnSync(windowsCsc(), ['/nologo', `/out:${join(bin, 'pdftotext.exe')}`, source], { encoding: 'utf8' });
  assert.equal(compiled.status, 0, `${compiled.stdout}${compiled.stderr}`);
}

describe('card PDF and 1099 branch coverage', () => {
  it('covers issuer detection, date/amount shapes, refs, and statement heuristics', () => {
    assert.equal(detectCardStatementProfile('CHASE VISA SIGNATURE'), 'chase-ink');
    assert.equal(detectCardStatementProfile('GENERIC STORE CARD'), 'generic-card');
    assert.equal(looksLikeCardStatement('VISA STATEMENT TRANSACTION LIST'), true);
    assert.equal(looksLikeCardStatement('lunch receipt total 12.00'), false);

    const iso = parseCardStatementText('GENERIC\nStatement Date: 2026-01-15\n2026-01-03 2026-01-04 SHOP REF:ABC12345 10.00');
    assert.equal(iso.rows[0]?.issuerRef, 'ABC12345');
    assert.equal(iso.rows[0]?.txnDate, '2026-01-03');

    const one = parseCardStatementText('Closing Date: 01/15/2026\n01/03/2026 SYNTHETIC SHOP 10.00');
    assert.equal(one.rows[0]?.postDate, '2026-01-03');

    const cr = parseCardStatementText('Closing Date: 01/15/2026\n01/03 01/04 MERCHANT CREDIT 12.00 CR');
    assert.equal(cr.rows[0]?.amountCents, 1200n);

    const padded = parseCardStatementText(`Closing Date: 01/15/2026\n01/03 01/04 MERCHANT CREDIT 12.00${'\t'.repeat(4000)}CR`);
    assert.equal(padded.rows[0]?.amountCents, 1200n);

    const paren = parseCardStatementText('Closing Date: 01/15/2026\n01/03 01/04 CREDIT ADJUST (12.00)');
    assert.equal(paren.rows[0]?.amountCents, 1200n);

    const yearless = parseCardStatementText('01/03 01/04 SHOP 10.00');
    assert.equal(yearless.errors.length > 0, true);

    const badDate = parseCardStatementText('Closing Date: 01/15/2026\n13/40 13/41 SHOP 10.00');
    assert.equal(badDate.errors.length > 0, true);

    const zero = parseCardStatementText('Closing Date: 01/15/2026\n01/03 01/04 ZERO LINE 0.00');
    assert.equal(zero.errors.some((e) => e.message === 'zero amount'), true);

    const feed = parseCardStatementText('Closing Date: 01/15/2026\n\f01/03 01/04 SHOP 10.00');
    assert.equal(feed.rows[0]?.page, 2);

    const later = splitRowsByTaxYear([{ txnDate: '2027-01-02', postDate: '2027-01-03' }], 2026);
    assert.equal(later.laterYear.length, 1);
    const priorPostedPrior = splitRowsByTaxYear([{ txnDate: '2025-11-02', postDate: '2025-11-03' }], 2026);
    assert.equal(priorPostedPrior.priorYearCutoff[0]?.reason, 'prior_year_transaction');
    assert.throws(() => splitRowsByTaxYear([], 1899), /taxYear/);
  });

  it('covers PDF bounds, pdftotext fallback, and intake of a yearless card PDF', () => {
    assert.throws(() => readCardPdfStatement(new Uint8Array(0)), /exceeds bounds/);
    const emptyPdf = new TextEncoder().encode('%PDF-1.4\n%%EOF\n');
    const noPath = readCardPdfStatement(emptyPdf);
    assert.equal(noPath.statement.rows.length, 0);

    const dir = tempDir();
    const bin = join(dir, 'bin');
    mkdirSync(bin);
    const stored = join(dir, 'stmt with spaces.pdf');
    writeFileSync(stored, emptyPdf);
    installFakePdftotext(bin);
    const prev = process.env['PATH'];
    process.env['PATH'] = `${bin}${process.platform === 'win32' ? ';' : ':'}${prev ?? ''}`;
    try {
      const fallback = readCardPdfStatement(emptyPdf, stored);
      assert.equal(fallback.extractorId, 'pdftotext-card');
      assert.equal(fallback.statement.rows.length, 1);
    } finally {
      process.env['PATH'] = prev;
    }

    const booksDir = tempDir();
    const b = Books.create(join(booksDir, 'books.sqlite'), { name: 'Branch Card Co. (SYNTHETIC)' }, { clock: counterClock() });
    b.addActor({ handle: 'sam', kind: 'human', displayName: 'Sam Test' });
    b.addActor({ handle: 'bot', kind: 'agent', displayName: 'Intake agent' });
    b.addAccount({ number: '2100', name: 'Credit card', class: 'L' }, 'sam');
    b.addAccount({ number: '9999', name: 'Suspense', class: 'A' }, 'sam');
    const drop = join(booksDir, 'drop');
    mkdirSync(drop);
    writeFileSync(join(drop, 'yearless.pdf'), pdfWith(['CHASE INK CREDIT CARD STATEMENT', '01/03 01/04 SHOP 10.00']));
    const [item] = intake(b, join(drop, 'yearless.pdf'), { by: 'bot', bankAccount: '2100', offsetAccount: '9999' });
    assert.equal(item?.proposals, null);
    assert.match(item?.notes.join('\n') ?? '', /could not be read|no statement closing date/);

    writeFileSync(join(drop, 'ok.pdf'), pdfWith([
      'UMPQUA BANK VISA', 'Closing Date: 01/12/2026', '01/05/2026 01/06/2026 SYNTHETIC FUEL 42.00',
    ]));
    const storedOnly = intake(b, join(drop, 'ok.pdf'), { by: 'bot' });
    assert.match(storedOnly[0]?.notes.join('\n') ?? '', /rows read/);
    assert.throws(() => intake(b, join(drop, 'ok.pdf'), { by: 'bot', taxYear: 1899 }), /taxYear/);

    const prepared = prepareStatementRows(b, [], undefined);
    const checks = identityChecks(prepared, ['not-an-object']);
    assert.equal((checks as { taxYear: null }).taxYear, null);
  });

  it('covers remaining payment-rail labels, DIV year checks, and CLI --tax-year usage', async () => {
    assert.equal(classifyPaymentRail({ description: 'VISA POS SYNTHETIC' }), 'credit_card');
    assert.equal(classifyPaymentRail({ description: 'ACH PAYMENT SYNTHETIC' }), 'ach');
    assert.equal(classifyPaymentRail({ description: 'WIRE OUT SYNTHETIC' }), 'wire');
    assert.equal(classifyPaymentRail({ description: 'CHECK 1001 SYNTHETIC' }), 'check');
    assert.equal(classifyPaymentRail({ description: 'CASH WITHDRAWAL' }), 'cash');
    assert.equal(classifyPaymentRail({ rail: 'not-a-rail', description: 'plain vendor' }), 'other');
    assert.equal(classifyPaymentRail({ description: 'PAYPAL TRANSFER' }), 'other');
    const noW9 = evaluate1099FromPayments({
      taxYear: 2025, entityType: 'individual', category: 'rents',
      payments: [{ amountCents: 60_000n, rail: 'check' }],
    });
    assert.equal(noW9.missingW9Flag, true);
    assert.throws(
      () => evaluate1099DivAep({ taxYear: 1899, distributionCents: 1n, aaaBalanceCents: 0n, accumulatedEpCents: 0n }),
      /taxYear/,
    );
    assert.throws(
      () => evaluate1099FromPayments({
        taxYear: 2026, entityType: 'individual', category: 'general_services',
        payments: [{ amountCents: -1n, rail: 'ach' }],
      }),
      /non-negative/,
    );

    const dir = tempDir();
    const books = join(dir, 'books.sqlite');
    const out: string[] = [];
    const err: string[] = [];
    const io: Io = { out: (t) => out.push(t), err: (t) => err.push(t), interactive: false, prompt: () => Promise.resolve('') };
    assert.equal(await main(['init', '--name', 'CLI Tax Year Co. (SYNTHETIC)', '--books', books], io), 0);
    const code = await main(['intake', dir, '--as', 'pat', '--tax-year', '26', '--books', books], io);
    assert.equal(code, 2);
    assert.match(err.join('\n'), /four-digit year/);
  });
});
