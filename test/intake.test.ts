import { strict as assert } from 'node:assert';
import { chmodSync, copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { Books } from '../src/core/index.ts';
import { intake } from '../src/intake/index.ts';
import { counterClock, tempDir } from './helpers.ts';

const FIX = join(import.meta.dirname, 'fixtures', 'bank');
const PDF = Buffer.from('%PDF-1.4\n% synthetic receipt, not a real PDF body\n');
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
const JPG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46]);

function books() {
  const dir = tempDir();
  const b = Books.create(join(dir, 'books.sqlite'), { name: 'Intake Test Co. (SYNTHETIC)' }, { clock: counterClock() });
  b.addActor({ handle: 'sam', kind: 'human', displayName: 'Sam Test' });
  b.addActor({ handle: 'bot', kind: 'agent', displayName: 'Intake agent' });
  b.addAccount({ number: '1010', name: 'Checking', class: 'A' }, 'sam');
  b.addAccount({ number: '2100', name: 'Credit card', class: 'L' }, 'sam');
  b.addAccount({ number: '9999', name: 'Suspense', class: 'A' }, 'sam');
  b.addAccount({ number: '6100', name: 'Rent', class: 'X' }, 'sam');
  const drop = join(dir, 'drop');
  mkdirSync(drop);
  return { b, dir, drop };
}

const ACCTS = { bankAccount: '1010', offsetAccount: '9999' } as const;

describe('intake', () => {
  it('stores a bank CSV and proposes one balanced, cited, unposted entry per row', () => {
    const { b, drop } = books();
    const file = join(drop, 'chase.csv');
    copyFileSync(join(FIX, 'chase-checking.csv'), file);
    const [item] = intake(b, file, { by: 'bot', ...ACCTS });
    assert.equal(item?.status, 'added');
    assert.equal(item?.kind, 'bank_csv');
    assert.equal(item?.source, 'S-0001');
    assert.deepEqual(item?.proposals, { first: 1, last: 3 });
    const props = b.proposals('open');
    assert.equal(props.length, 3);
    assert.equal(b.proposals('posted').length, 0, 'nothing is posted');
    const rent = props[2]!;
    assert.equal(rent.proposedBy, 'bot');
    assert.equal(rent.entry.date, '2025-01-05');
    assert.equal(rent.entry.memo, 'OFFICE RENT, SUITE 100');
    assert.deepEqual(rent.entry.lines.map((l) => [l.account, l.amountCents]), [['1010', '-100000'], ['9999', '100000']]);
    assert.deepEqual(rent.entry.cites, [{ n: 1, source: 'S-0001', page: null, line: 4, quote: 'OFFICE RENT, SUITE 100', quoteChecked: true }]);
    const src = b.source('S-0001');
    assert.equal(src.originalName, 'chase.csv');
    assert.equal(src.mediaType, 'text/csv');
    assert.match(src.storedPath, /^sources\/[0-9a-f]{2}\/[0-9a-f]{64}\.csv$/);
    const [x] = b.extractions('S-0001');
    assert.equal(x?.extractor, 'bank-csv@1');
    assert.equal(x?.profile, 'chase-checking');
    assert.equal(x?.rowCount, 3);
    assert.deepEqual(x?.proposals, { first: 1, last: 3 });
    assert.equal((x?.checks as { balance: { status: string } }).balance.status, 'tied');
    assert.equal(x?.recordedBy, 'bot');
    assert.equal(b.verify().ok, true, JSON.stringify(b.verify().problems));
  });

  it('a human can approve and post an intake proposal, and the books still verify', () => {
    const { b, drop } = books();
    copyFileSync(join(FIX, 'generic-signed.csv'), join(drop, 'g.csv'));
    intake(b, join(drop, 'g.csv'), { by: 'bot', ...ACCTS });
    const ref = 'proposal:2';
    b.sign({ subject: ref, role: 'approver', statement: 'deposit matches', contentHash: b.subject(ref).contentHash }, 'sam');
    assert.equal(b.post(2, 'sam').totalCents, 250000n);
    assert.equal(b.trialBalance().balanced, true);
    assert.equal(b.verify().ok, true);
  });

  it('a credit card account: purchases credit the card, payments debit it', () => {
    const { b, drop } = books();
    copyFileSync(join(FIX, 'chase-card.csv'), join(drop, 'card.csv'));
    intake(b, join(drop, 'card.csv'), { by: 'bot', bankAccount: '2100', offsetAccount: '9999' });
    const [purchase, payment] = b.proposals('open');
    assert.deepEqual(purchase?.entry.lines.map((l) => l.amountCents), ['-2999', '2999']);
    assert.deepEqual(payment?.entry.lines.map((l) => l.amountCents), ['2999', '-2999']);
  });

  it('takes in a folder in sorted order: CSVs, PDFs and images; skips the rest with a reason', () => {
    const { b, drop } = books();
    copyFileSync(join(FIX, 'wells-fargo.csv'), join(drop, 'b-wells.csv'));
    writeFileSync(join(drop, 'a-receipt.pdf'), PDF);
    mkdirSync(join(drop, 'photos'));
    writeFileSync(join(drop, 'photos', 'lunch.png'), PNG);
    writeFileSync(join(drop, 'photos', 'taxi.jpg'), JPG);
    writeFileSync(join(drop, 'notes.docx'), Buffer.from([0x50, 0x4b, 0x03, 0x04, 0, 0]));
    writeFileSync(join(drop, 'empty.csv'), '');
    writeFileSync(join(drop, '.DS_Store'), 'x');
    mkdirSync(join(drop, '.git'));
    writeFileSync(join(drop, '.git', 'x.csv'), 'x');
    const items = intake(b, drop, { by: 'bot', ...ACCTS });
    assert.deepEqual(items.map((i) => [i.path, i.status, i.kind]), [
      ['.DS_Store', 'skipped', null],
      ['.git', 'skipped', null],
      ['a-receipt.pdf', 'added', 'pdf'],
      ['b-wells.csv', 'added', 'bank_csv'],
      ['empty.csv', 'skipped', null],
      ['notes.docx', 'skipped', null],
      ['photos/lunch.png', 'added', 'image'],
      ['photos/taxi.jpg', 'added', 'image'],
    ]);
    assert.match(items[5]?.reason ?? '', /unsupported type \(application\/zip\)/);
    assert.match(items[2]?.notes[0] ?? '', /OCR comes in a later phase/);
    assert.equal(b.source('S-0001').mediaType, 'application/pdf');
    assert.equal(b.source('S-0003').mediaType, 'image/png');
    assert.equal(b.proposals().length, 3);
    // A receipt can be cited by a proposal, by page; its quote is recorded as unchecked.
    const p = b.propose({ date: '2025-01-02', memo: 'Lunch receipt', lines: [{ account: '6100', amountCents: 1200n }, { account: '1010', amountCents: -1200n }], cites: [{ source: 'S-0003', page: 1, quote: 'TOTAL 12.00' }] }, 'bot');
    assert.equal(p.entry.cites[0]?.quoteChecked, false);
    assert.equal(b.verify().ok, true);
  });

  it('deduplicates by content: the same bytes twice, under any name, store nothing new and propose nothing new', () => {
    const { b, drop } = books();
    copyFileSync(join(FIX, 'bofa-card.csv'), join(drop, 'jan.csv'));
    copyFileSync(join(FIX, 'bofa-card.csv'), join(drop, 'jan-copy.csv'));
    const items = intake(b, drop, { by: 'bot', ...ACCTS });
    assert.deepEqual(items.map((i) => [i.path, i.status, i.source]), [['jan-copy.csv', 'added', 'S-0001'], ['jan.csv', 'duplicate', 'S-0001']]);
    assert.match(items[1]?.notes[0] ?? '', /same bytes as S-0001 \(jan-copy.csv\)/);
    const again = intake(b, drop, { by: 'bot', ...ACCTS });
    assert.deepEqual(again.map((i) => i.status), ['duplicate', 'duplicate']);
    assert.equal(b.sources().length, 1);
    assert.equal(b.proposals().length, 2);
    assert.equal(b.extractions().length, 1);
  });

  it('a CSV taken in without accounts is stored and read; a later intake with accounts proposes once', () => {
    const { b, drop } = books();
    copyFileSync(join(FIX, 'capital-one-card.csv'), join(drop, 'c1.csv'));
    const [first] = intake(b, join(drop, 'c1.csv'), { by: 'bot' });
    assert.equal(first?.status, 'added');
    assert.equal(first?.proposals, null);
    assert.match(first?.notes.join(' ') ?? '', /2 rows read; run intake again with --bank-account and --offset-account/);
    const [second] = intake(b, join(drop, 'c1.csv'), { by: 'bot', bankAccount: '2100', offsetAccount: '9999' });
    assert.equal(second?.status, 'duplicate');
    assert.deepEqual(second?.proposals, { first: 1, last: 2 });
    const [third] = intake(b, join(drop, 'c1.csv'), { by: 'bot', bankAccount: '2100', offsetAccount: '9999' });
    assert.equal(third?.proposals, null);
    assert.equal(b.proposals().length, 2);
  });

  it('flags a different file under a name already seen as a possible revision', () => {
    const { b, drop } = books();
    const file = join(drop, 'statement.csv');
    copyFileSync(join(FIX, 'generic-signed.csv'), file);
    intake(b, file, { by: 'bot', ...ACCTS });
    writeFileSync(file, readFileSync(file, 'utf8') + '2025-01-20,Late fee,-25.00\n');
    const [item] = intake(b, file, { by: 'bot', ...ACCTS });
    assert.equal(item?.source, 'S-0002');
    assert.match(item?.notes[0] ?? '', /same file name as S-0001 but different content: possibly a revised copy/);
  });

  it('a CSV with an unreadable row is stored but proposes nothing, and says which lines', () => {
    const { b, drop } = books();
    writeFileSync(join(drop, 'bad.csv'), 'Date,Description,Amount\n2025-01-01,A,1.00\n2025-01-02,B,1.005\n');
    const [item] = intake(b, join(drop, 'bad.csv'), { by: 'bot', ...ACCTS });
    assert.equal(item?.status, 'added');
    assert.equal(item?.proposals, null);
    assert.match(item?.notes.join(' ') ?? '', /1 row\(s\) could not be read.*line 3/);
    assert.equal(b.proposals().length, 0);
    assert.equal(b.extractions().length, 0);
  });

  it('a .csv that is not a bank export is still stored as evidence, with the reason it was not read', () => {
    const { b, drop } = books();
    writeFileSync(join(drop, 'list.csv'), 'name,colour\nwidget,blue\n');
    const [item] = intake(b, join(drop, 'list.csv'), { by: 'bot', ...ACCTS });
    assert.equal(item?.status, 'added');
    assert.match(item?.notes[0] ?? '', /not read as a bank or card CSV: no header row/);
    writeFileSync(join(drop, 'nul.csv'), Buffer.from('Date,Amount\n\u0000'));
    assert.match(intake(b, join(drop, 'nul.csv'), { by: 'bot' })[0]?.notes[0] ?? '', /NUL/);
  });

  it('checks the accounts and the actor before touching anything', () => {
    const { b, drop } = books();
    copyFileSync(join(FIX, 'generic-signed.csv'), join(drop, 'g.csv'));
    const f = join(drop, 'g.csv');
    assert.throws(() => intake(b, f, { by: 'bot', bankAccount: '1010' }), /both --bank-account and --offset-account/);
    assert.throws(() => intake(b, f, { by: 'bot', bankAccount: '1234', offsetAccount: '9999' }), /no account 1234/);
    assert.throws(() => intake(b, f, { by: 'bot', bankAccount: '1010', offsetAccount: '1235' }), /no account 1235/);
    assert.throws(() => intake(b, f, { by: 'bot', bankAccount: '6100', offsetAccount: '9999' }), /must be an asset/);
    assert.throws(() => intake(b, f, { by: 'bot', bankAccount: '1010', offsetAccount: '1010' }), /must differ/);
    assert.throws(() => intake(b, f, { by: 'nobody' }), /nobody/);
    assert.throws(() => intake(b, join(drop, 'missing.csv'), { by: 'bot' }), /nothing at/);
    assert.equal(b.sources().length, 0);
  });

  it('passes the profile, date order and provenance through', () => {
    const { b, drop } = books();
    writeFileSync(join(drop, 'uk.csv'), 'Date,Description,Amount\n01/02/2025,A,1.00\n');
    intake(b, join(drop, 'uk.csv'), { by: 'bot', ...ACCTS, profile: 'generic', dateOrder: 'dmy', provenance: 'third_party' });
    assert.equal(b.proposal(1).entry.date, '2025-02-01');
    assert.equal(b.source('S-0001').provenance, 'third_party');
  });

  it('a row with no description gets a placeholder memo and no quote', () => {
    const { b, drop } = books();
    writeFileSync(join(drop, 'n.csv'), 'Date,Amount\n2025-01-01,1.00\n');
    intake(b, join(drop, 'n.csv'), { by: 'bot', ...ACCTS });
    assert.equal(b.proposal(1).entry.memo, '(no description)');
    assert.equal(b.proposal(1).entry.cites[0]?.quote, null);
  });
});

describe('intake: a file the operating system will not let us read', () => {
  it('is skipped with a reason, and the other files in the folder are still taken in', (t) => {
    if (process.platform === 'win32' || process.getuid?.() === 0) {
      t.skip('file permissions do not stop reading on Windows or as root');
      return;
    }
    const { b, drop } = books();
    copyFileSync(join(FIX, 'chase-checking.csv'), join(drop, 'a.csv'));
    copyFileSync(join(FIX, 'bofa-checking.csv'), join(drop, 'b-locked.csv'));
    copyFileSync(join(FIX, 'wells-fargo.csv'), join(drop, 'c.csv'));
    chmodSync(join(drop, 'b-locked.csv'), 0o000);
    mkdirSync(join(drop, 'd-locked-dir'));
    copyFileSync(join(FIX, 'chase-card.csv'), join(drop, 'd-locked-dir', 'inside.csv'));
    chmodSync(join(drop, 'd-locked-dir'), 0o000);
    try {
      const items = intake(b, drop, { by: 'bot', ...ACCTS });
      assert.deepEqual(items.map((i) => [i.path, i.status]), [['a.csv', 'added'], ['b-locked.csv', 'skipped'], ['c.csv', 'added'], ['d-locked-dir', 'skipped']]);
      assert.match(items[1]?.reason ?? '', /permission denied/);
      assert.match(items[3]?.reason ?? '', /permission denied/);
      assert.ok(b.verify().ok);
    } finally {
      chmodSync(join(drop, 'b-locked.csv'), 0o644);
      chmodSync(join(drop, 'd-locked-dir'), 0o755);
      b.close();
    }
  });
});
