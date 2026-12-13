// Red-team tests: financial data that must never reach a public bug report.
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { buildFeedbackReport, feedbackUrl, redactText } from '../src/feedback/feedback.ts';

const opts = { env: {}, homeDir: '/home/fakeuser' };
const clean = (text: string): string => redactText(text, opts);
const fixtures = join(import.meta.dirname, 'fixtures', 'bank');

/** Words of four or more letters in a text, ignoring our own markers. */
function words(text: string): string[] {
  return (text.match(/[A-Za-z]{4,}/g) ?? []).filter((w) => !/REDACTED/.test(w));
}

describe('financial redaction: bank statement files', () => {
  for (const file of readdirSync(fixtures).filter((f) => f.endsWith('.csv'))) {
    it('removes every row, payee and amount of ' + file, () => {
      const text = readFileSync(join(fixtures, file), 'utf8');
      const out = clean(text);
      for (const w of words(text)) assert.ok(!out.includes(w), file + ': "' + w + '" leaked into ' + JSON.stringify(out));
      assert.doesNotMatch(out, /\d+\.\d{2}/, file + ': an amount leaked');
      assert.doesNotMatch(out, /\d{1,2}\/\d{1,2}\/\d{2,4}/, file + ': a date leaked');
    });
  }

  it('removes bank rows pasted into an error message, keeping the error itself', () => {
    const pasted = [
      'Error: could not read row 4',
      'Details,Posting Date,Description,Amount,Type,Balance,Check or Slip #',
      'DEBIT,01/15/2025,"SYNTHETIC COFFEE ROASTERS #12",-4.50,DEBIT_CARD,1495.50,,',
      'CREDIT,01/10/2025,ACH DEPOSIT EXAMPLE CLIENT LLC,500.00,ACH_CREDIT,1500.00,,',
      '    at parse (src/intake/bank-csv/parse.ts:90:7)',
    ].join('\n');
    const out = clean(pasted);
    assert.equal(out, 'Error: could not read row 4\n[REDACTED:bank-row]\n    at parse (src/intake/bank-csv/parse.ts:90:7)');
  });

  it('removes a record whose quoted description runs over two lines', () => {
    const out = clean('before\n01/06/2025,"TWO LINE\nDESCRIPTION",-5.00\nafter');
    assert.equal(out, 'before\n[REDACTED:bank-row]\nafter');
  });

  it('removes semicolon and tab separated rows, and JSON transactions', () => {
    assert.equal(clean('15.01.2025;SYNTHETIC BAKERY;-12.00'), '[REDACTED:bank-row]');
    assert.equal(clean('2025-01-03\tSYNTHETIC RENT\t-1000.00'), '[REDACTED:bank-row]');
    assert.equal(clean('row: {"date":"2025-01-02","description":"ACME PAYROLL","amount":-1200.5}'), '[REDACTED:bank-row]');
  });
});

describe('financial redaction: numbers and amounts', () => {
  const cases: [string, string][] = [
    ['routing number 021000021 rejected', 'routing number [REDACTED:account-number] rejected'],
    ['account 123456789012 not found', 'account [REDACTED:account-number] not found'],
    ['acct # 4321 closed', 'acct # [REDACTED:account-number] closed'],
    ['Account: 000123456', 'Account: [REDACTED:account-number]'],
    ['card ****1234 declined', 'card [REDACTED:account-number] declined'],
    ['IBAN GB82 WEST 1234 5698 7654 32', 'IBAN [REDACTED:account-number]'],
    ['transfer to 1234 5678 9012 failed', 'transfer to [REDACTED:account-number] failed'],
    ['paid $1,234.56 twice', 'paid [REDACTED:amount] twice'],
    ['balance (45.00) shown', 'balance [REDACTED:amount] shown'],
    ['memo says 12.50 USD', 'memo says [REDACTED:amount] USD'],
    ['off by -4.50', 'off by [REDACTED:amount]'],
    ['total 1,000,000.00', '[REDACTED:bank-row]'],
  ];
  for (const [input, expected] of cases) {
    it('redacts ' + input, () => {
      assert.equal(clean(input), expected);
    });
  }

  it('redacts SSN- and EIN-shaped numbers', () => {
    // data-guard: allow
    const text = ['id ', '123', '-', '45', '-', '6789', ' and ', '12', '-', '3456789'].join('');
    const out = clean(text);
    assert.equal(out, 'id [REDACTED:account-number] and [REDACTED:account-number]');
  });

  it('keeps dates, versions, line numbers and references', () => {
    for (const s of ['on 2025-01-15 and 01/15/2025', 'version 1.2.3 node v24.22.3', 'at store.ts:10:5', 'proposal:3 je:12 src:S-0001', 'took 12.5 ms, 3 rows']) {
      assert.equal(clean(s), s);
    }
  });

  it('keeps ordinary error messages and commands readable', () => {
    for (const s of ['Error: database is locked, try again, later', 'Steps: 1. run sa intake stmt.csv, 2. run sa verify', 'sa account add 1000 Cash --class A', 'TypeError: Cannot read properties of undefined']) {
      assert.equal(clean(s), s);
    }
  });
});

describe('financial redaction: books paths and files', () => {
  const cases: [string, string][] = [
    ['open /home/fakeuser/clients/Acme Holdings LLC/2025/books.sqlite failed', 'open [REDACTED:books-path]/books.sqlite failed'],
    ["ENOENT, open 'clients/Epsilon LLC/books.sqlite'", "ENOENT, open '[REDACTED:books-path]/books.sqlite'"],
    ['sa status --books "C:\\Engagements\\Gamma Inc\\books.sqlite"', 'sa status --books "[REDACTED:books-path]\\books.sqlite"'],
    ['see demo/books.sqlite-wal', 'see [REDACTED:books-path]/books.sqlite-wal'],
  ];
  for (const [input, expected] of cases) {
    it('hides the folders in ' + input, () => {
      const out = clean(input);
      assert.equal(out, expected);
      for (const name of ['Acme', 'Holdings', 'Epsilon', 'Gamma', 'Engagements', 'clients']) assert.ok(!out.includes(name), name);
    });
  }

  it('replaces an attached books database with a marker', () => {
    assert.equal(clean('SQLite format 3\u0000\u0010\u0000Acme Holdings LLC binary data'), '[REDACTED:books-file]');
  });
});

describe('financial redaction: whole reports', () => {
  it('scrubs the title, the description and the attached log of a bug report, in the text and in the link', () => {
    const log = readFileSync(join(fixtures, 'chase-checking.csv'), 'utf8') + '\nfailed for /srv/clients/Zeta Holdings/books.sqlite account 987654321';
    const report = buildFeedbackReport(
      { kind: 'bug', title: 'Intake breaks on some rows', description: 'Row DEBIT,01/15/2025,"SYNTHETIC COFFEE ROASTERS #12",-4.50,DEBIT_CARD,1495.50,, fails', error: log },
      { packageName: 'sovereign-accounting', packageVersion: '0.0.0', env: {}, homeDir: '/home/fakeuser' },
    );
    const link = feedbackUrl(report);
    const all = link.body + '\n' + decodeURIComponent(link.url) + '\n' + report.title;
    for (const secret of ['COFFEE', 'ROASTERS', 'Zeta', '987654321', '1495.50', '4.50', '500.00']) assert.ok(!all.includes(secret), secret + ' leaked');
  });

  it('is idempotent on financial text', () => {
    const text = 'account 123456789 routing 021000021 $5.00 /a/B C/books.sqlite\n01/02/2025,X Y,-1.00';
    const once = clean(text);
    assert.equal(clean(once), once);
  });

  it('stays fast on hostile long inputs', () => {
    const big = 190_000;
    const inputs = ['1 '.repeat(big / 2), '1,'.repeat(big / 2), 'books.sqlite '.repeat(big / 13), '/a '.repeat(big / 3), 'a,'.repeat(big / 2), '"'.repeat(big), 'account '.repeat(big / 8), '$'.repeat(big), '1.00,'.repeat(big / 5), ' ,'.repeat(big / 2)];
    const started = Date.now();
    for (const input of inputs) clean(input);
    assert.ok(Date.now() - started < 15_000, 'too slow');
  });
});

describe('financial redaction: books path beside a random-looking folder', () => {
  it('removes the whole client folder even when an earlier folder name looks like a random secret', () => {
    const out = clean('refused: cannot open /tmp/sa-fb-play-Qx7Zk2pLm9/my-books/clients/Zeta Holdings LLC/books.sqlite');
    assert.ok(!out.includes('Holdings') && !out.includes('Zeta'), out);
    assert.ok(out.includes('[REDACTED:books-path]/books.sqlite'), out);
  });
});

describe('financial redaction: review findings on the accounting rules', () => {
  it('hides a quoted relative books path whose first folder word has spaces', () => {
    assert.equal(clean('--books "Acme Corp/books.sqlite"'), '--books "[REDACTED:books-path]/books.sqlite"');
    assert.equal(clean("open 'Zeta Holdings LLC/2025/books.sqlite'"), "open '[REDACTED:books-path]/books.sqlite'");
  });

  it('does not swallow prose between two paths separated by a comma', () => {
    assert.equal(clean('see /a/b, and /c/books.sqlite'), 'see /a/b, and [REDACTED:books-path]/books.sqlite');
  });

  it('keeps sentences that have commas and an amount or header words', () => {
    assert.equal(clean('I tried a, b, and it cost $5.00'), 'I tried a, b, and it cost [REDACTED:amount]');
    assert.equal(clean('The date, description, and amount were wrong.'), 'The date, description, and amount were wrong.');
    assert.equal(clean('Steps: open the file, check the total, compare $5.00'), 'Steps: open the file, check the total, compare [REDACTED:amount]');
  });

  it('does not let an unmatched quote in prose merge the rest of the report', () => {
    const text = 'He said "hello\nthen, later, it cost $5.00 and stopped\nlast line of report';
    assert.equal(clean(text), 'He said "hello\nthen, later, it cost [REDACTED:amount] and stopped\nlast line of report');
  });
});

describe('financial redaction: rows without a date', () => {
  it('removes a row whose quoted payee is lower-case words', () => {
    assert.equal(clean('DEBIT,"synthetic coffee roasters",-4.50'), '[REDACTED:bank-row]');
  });
});

describe('financial redaction: books database after an error message', () => {
  it('replaces an attached books database even when --error text comes first', () => {
    assert.equal(clean('boom\n\nSQLite format 3\u0000\u0010\u0000Zeta Holdings LLC client data'), 'boom\n\n[REDACTED:books-file]');
  });
});

describe('financial redaction: final review findings', () => {
  it('removes a statement record whose quoted field runs over five or more lines', () => {
    assert.equal(clean('01/06/2025,"LINE ONE\nSECRET TWO\nSECRET THREE\nSECRET FOUR\nSECRET FIVE",-5.00\nafter'), '[REDACTED:bank-row]\nafter');
  });

  it('hides a statement record whose quoted field never closes', () => {
    assert.equal(clean('before\n01/06/2025,"LINE ONE\nSECRET TWO\nnever closed'), 'before\n[REDACTED:bank-row]');
  });

  it('keeps the words SQLite format 3 when they are mentioned in prose', () => {
    assert.equal(clean('The log starts with SQLite format 3 and then fails\nsteps kept'), 'The log starts with SQLite format 3 and then fails\nsteps kept');
  });
});

describe('financial redaction: adversarial review 8 findings', () => {
  it('does not swallow prose or an earlier path before a books path', () => {
    assert.equal(clean('see /a/b and then /home/u/Clients/Acme/books.sqlite'), 'see /a/b and then [REDACTED:books-path]/books.sqlite');
    assert.equal(clean('see C:/a/b and D:/Clients/Zeta Corp/books.sqlite'), 'see C:/a/b and [REDACTED:books-path]/books.sqlite');
  });

  it('still redacts client folders with spaces', () => {
    assert.equal(clean('in Clients/Zeta Corp/books.sqlite ok'), 'in [REDACTED:books-path]/books.sqlite ok');
    assert.equal(clean('file "Acme Corp/books.sqlite"'), 'file "[REDACTED:books-path]/books.sqlite"');
  });

  it('removes a pretty-printed JSON transaction', () => {
    assert.equal(clean('{\n "date": "2025-01-06",\n "description": "ACME PAYROLL",\n "amount": -5.00\n}'), '[REDACTED:bank-row]');
    assert.equal(clean('config {\n  retries: 3\n}'), 'config {\n  retries: 3\n}');
  });

  it('joins a multi-line quoted secret even when the first line ends in an escaped quote', () => {
    assert.equal(clean('export VAR="val\\"\nSECRETCONT"\nafter'), 'export VAR=[REDACTED]\nafter');
  });
});
