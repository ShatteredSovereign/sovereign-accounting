import { strict as assert } from 'node:assert';
import { generateKeyPairSync } from 'node:crypto';
import { writeFileSync, readFileSync, existsSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { Books } from '../src/core/index.ts';
import { counterClock, postVia, rentDraft, smallBooks, tempDir } from './helpers.ts';

describe('books lifecycle', () => {
  it('creates, refuses to overwrite, reopens and reports status', () => {
    const { books, path } = smallBooks();
    assert.equal(books.name, 'Test Co. (SYNTHETIC)');
    books.close();
    assert.throws(() => Books.create(path, { name: 'again' }), { code: 'DUPLICATE' });
    const again = Books.open(path);
    assert.deepEqual(again.status().accounts, 3);
    assert.equal(again.actors().length, 3);
    again.close();
    assert.throws(() => Books.open(join(tempDir(), 'missing.sqlite')), { code: 'NOT_FOUND' });
  });

  it('refuses a SQLite file that is not a books file', () => {
    const p = join(tempDir(), 'other.sqlite');
    writeFileSync(p, '');
    assert.throws(() => Books.open(p), { code: 'SCHEMA' });
  });
});

describe('actors and accounts', () => {
  it('validates and refuses duplicates', () => {
    const { books } = smallBooks();
    assert.throws(() => books.addActor({ handle: 'alex', kind: 'human', displayName: 'x' }), { code: 'DUPLICATE' });
    assert.throws(() => books.addActor({ handle: 'zed', kind: 'robot' as never, displayName: 'x' }), { code: 'INVALID_INPUT' });
    assert.throws(() => books.addActor({ handle: 'zed', kind: 'agent', displayName: 'x', publicKey: 'nope' }), { code: 'INVALID_INPUT' });
    assert.throws(() => books.addAccount({ number: '1000', name: 'Dup', class: 'A' }, 'alex'), { code: 'DUPLICATE' });
    assert.throws(() => books.addAccount({ number: '１０００', name: 'Look-alike', class: 'A' }, 'alex'), { code: 'INVALID_INPUT' });
    assert.throws(() => books.addAccount({ number: '1100', name: 'X', class: 'Q' as never }, 'alex'), { code: 'INVALID_INPUT' });
    assert.throws(() => books.addAccount({ number: '1100', name: 'X', class: 'A', normal: 'Z' as never }, 'alex'), { code: 'INVALID_INPUT' });
    assert.throws(() => books.addAccount({ number: '1100', name: 'X', class: 'A' }, 'nobody'), { code: 'NOT_FOUND' });
  });

  it('derives the normal side from the class and allows contra accounts', () => {
    const { books } = smallBooks();
    assert.equal(books.addAccount({ number: '2000', name: 'Payables', class: 'L' }, 'alex').normal, 'C');
    assert.equal(books.addAccount({ number: '1590', name: 'Accumulated depreciation', class: 'A', normal: 'C' }, 'alex').normal, 'C');
    assert.equal(books.accounts().length, 5);
  });
});

describe('source documents', () => {
  it('stores a read-only content-addressed copy and leaves the original alone', () => {
    const { books, dir } = smallBooks();
    const file = join(dir, 'receipt.pdf');
    writeFileSync(file, '%PDF-1.4 fake receipt');
    const s = books.addSource({ path: file, provenance: 'third_party' }, 'bot');
    assert.equal(s.displayNo, 'S-0002');
    assert.equal(s.mediaType, 'application/pdf');
    assert.equal(s.receivedBy, 'bot');
    assert.match(s.storedPath, /^sources\/[0-9a-f]{2}\/[0-9a-f]{64}\.pdf$/);
    assert.equal(readFileSync(file, 'utf8'), '%PDF-1.4 fake receipt');
    const stored = join(dir, ...s.storedPath.split('/'));
    assert.ok(existsSync(stored));
    if (process.platform !== 'win32') assert.equal(statSync(stored).mode & 0o222, 0);
    assert.equal(books.sources().length, 2);
  });

  it('refuses an exact duplicate and names the existing document', () => {
    const { books, dir } = smallBooks();
    const copy = join(dir, 'renamed-copy.csv');
    writeFileSync(copy, readFileSync(join(dir, 'statement.csv')));
    assert.throws(() => books.addSource({ path: copy }, 'alex'), /already source S-0001/);
  });

  it('keeps only a safe file name, detects types and refuses missing files', () => {
    const { books, dir } = smallBooks();
    // Windows forbids control characters in file names, so only the direction override is tested there.
    const bell = process.platform === 'win32' ? '' : '\u0007';
    const odd = join(dir, 'we\u202eird' + bell + '.png');
    writeFileSync(odd, Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]));
    const s = books.addSource({ path: odd }, 'alex');
    assert.equal(s.originalName, process.platform === 'win32' ? 'we_ird.png' : 'we_ird_.png');
    assert.equal(s.mediaType, 'image/png');
    assert.throws(() => books.addSource({ path: join(dir, 'nope.csv') }, 'alex'), { code: 'NOT_FOUND' });
    assert.throws(() => books.addSource({ path: odd, provenance: 'bank' as never }, 'alex'), { code: 'INVALID_INPUT' });
  });
});

describe('proposing, signing and posting', () => {
  it('an agent proposes, a human approves and posts', () => {
    const { books, src } = smallBooks();
    const p = books.propose(rentDraft(src), 'bot');
    assert.equal(p.postedAs, null);
    assert.equal(books.proposals('open').length, 1);
    assert.equal(books.trialBalance().rows.length, 0, 'a proposal does not touch the books');
    const ref = `proposal:${p.id}`;
    const sig = books.sign({ subject: ref, role: 'approver', statement: 'Matches statement line 2', contentHash: p.contentHash }, 'alex');
    assert.equal(sig.signer, 'alex');
    const e = books.post(p.id, 'alex');
    assert.equal(e.number, 1);
    assert.equal(e.totalCents, 100_000n);
    assert.equal(books.proposals('posted').length, 1);
    assert.equal(books.proposals('all').length, 1);
    assert.equal(books.signoffs(ref)[0]?.current, true);
    assert.ok(books.verify().ok);
  });

  it('agents can never sign or post', () => {
    const { books, src } = smallBooks();
    const p = books.propose(rentDraft(src), 'bot');
    const ref = `proposal:${p.id}`;
    assert.throws(() => books.sign({ subject: ref, role: 'approver', statement: 'ok', contentHash: p.contentHash }, 'bot'), /only humans sign/);
    assert.throws(() => books.sign({ subject: ref, role: 'approver', statement: 'ok', contentHash: p.contentHash }, 'system'), /only humans sign/);
    books.sign({ subject: ref, role: 'approver', statement: 'ok', contentHash: p.contentHash }, 'alex');
    assert.throws(() => books.post(p.id, 'bot'), /only humans post/);
  });

  it('posting needs an approver sign-off, not a preparer or reviewer one', () => {
    const { books, src } = smallBooks();
    const p = books.propose(rentDraft(src), 'bot');
    assert.throws(() => books.post(p.id, 'alex'), /no human approver sign-off/);
    books.sign({ subject: `proposal:${p.id}`, role: 'reviewer', statement: 'looked', contentHash: p.contentHash }, 'alex');
    assert.throws(() => books.post(p.id, 'alex'), /no human approver sign-off/);
  });

  it('signing refuses when the content is not what the person was shown', () => {
    const { books, src } = smallBooks();
    const p = books.propose(rentDraft(src), 'bot');
    assert.throws(() => books.sign({ subject: `proposal:${p.id}`, role: 'approver', statement: 'ok', contentHash: '00'.repeat(32) }, 'alex'), { code: 'CONFLICT' });
  });

  it('refuses duplicate sign-offs, double posting, bad roles and unsignable subjects', () => {
    const { books, src } = smallBooks();
    const p = books.propose(rentDraft(src), 'bot');
    const ref = `proposal:${p.id}`;
    books.sign({ subject: ref, role: 'approver', statement: 'ok', contentHash: p.contentHash }, 'alex');
    assert.throws(() => books.sign({ subject: ref, role: 'approver', statement: 'ok', contentHash: p.contentHash }, 'alex'), { code: 'DUPLICATE' });
    assert.throws(() => books.sign({ subject: ref, role: 'boss' as never, statement: 'ok', contentHash: p.contentHash }, 'alex'), { code: 'INVALID_INPUT' });
    books.post(p.id, 'alex');
    assert.throws(() => books.post(p.id, 'alex'), /already posted/);
    assert.throws(() => books.subject('je:1'), { code: 'NOT_ALLOWED' });
    assert.throws(() => books.subject('proposal:99'), { code: 'NOT_FOUND' });
    assert.throws(() => books.proposal(99), { code: 'NOT_FOUND' });
  });

  it('refuses unbalanced, empty, zero, float and out-of-range entries', () => {
    const { books, src } = smallBooks();
    const base = rentDraft(src);
    const bad: [unknown, RegExp | object][] = [
      [{ ...base, lines: [{ account: '6100', amountCents: 100n }, { account: '1000', amountCents: -99n }] }, { code: 'UNBALANCED' }],
      [{ ...base, lines: [{ account: '6100', amountCents: 100n }] }, { code: 'UNBALANCED' }],
      [{ ...base, lines: [] }, { code: 'UNBALANCED' }],
      [{ ...base, lines: [{ account: '6100', amountCents: 0n }, { account: '1000', amountCents: 0n }] }, /zero amount/],
      [{ ...base, lines: [{ account: '6100', amountCents: 0.1 }, { account: '1000', amountCents: -0.1 }] }, /bigint/],
      [{ ...base, lines: [{ account: '6100', amountCents: 10n ** 16n }, { account: '1000', amountCents: -(10n ** 16n) }] }, /outside the supported range/],
      [{ ...base, lines: [{ account: '9999', amountCents: 1n }, { account: '1000', amountCents: -1n }] }, { code: 'NOT_FOUND' }],
      [{ ...base, date: '2025-02-30' }, { code: 'INVALID_INPUT' }],
      [{ ...base, memo: '' }, { code: 'INVALID_INPUT' }],
      [{ ...base, kind: 'tax' }, { code: 'INVALID_INPUT' }],
      [{ ...base, lines: Array.from({ length: 501 }, (_, i) => ({ account: '1000', amountCents: i % 2 === 0 ? 1n : -1n })) }, /at most 500 lines/],
    ];
    for (const [draft, err] of bad) assert.throws(() => books.propose(draft as never, 'bot'), err as RegExp);
    assert.equal(books.proposals('all').length, 0, 'nothing refused was recorded');
  });

  it('keeps balances beyond 2^53 cents exact (a JS number would not)', () => {
    const { books, src } = smallBooks();
    const max = 10n ** 15n;
    books.batch(() => {
      for (let i = 0; i < 10; i++) postVia(books, rentDraft(src, max - 1n));
      postVia(books, rentDraft(src, 1n));
    });
    const expected = 10n * (max - 1n) + 1n;
    const row = books.trialBalance().rows.find((r) => r.account === '6100');
    assert.equal(row?.balanceCents, expected);
    assert.ok(row !== undefined && row.balanceCents > 2n ** 53n);
    assert.notEqual(BigInt(Number(expected)), expected, 'the same value as a float would be off');
    assert.ok(books.verify().ok);
  });

  it('requires citations that resolve, and checks quotes in text sources', () => {
    const { books, src } = smallBooks();
    const base = rentDraft(src);
    assert.throws(() => books.propose({ ...base, cites: [] }, 'bot'), /cite at least one/);
    assert.throws(() => books.propose({ ...base, cites: [{ source: 'S-0099' }] }, 'bot'), { code: 'NOT_FOUND' });
    assert.throws(() => books.propose({ ...base, cites: [{ source: src, line: 3, quote: 'Rent January' }] }, 'bot'), /does not appear on line 3/);
    assert.throws(() => books.propose({ ...base, cites: [{ source: src, quote: 'Rent February' }] }, 'bot'), /does not appear in the source/);
    assert.throws(() => books.propose({ ...base, cites: [{ source: src, page: 2 }] }, 'bot'), /only page 1/);
    assert.throws(() => books.propose({ ...base, cites: [{ source: src, line: 0 }] }, 'bot'), { code: 'INVALID_INPUT' });
    assert.throws(() => books.propose({ ...base, cites: Array.from({ length: 51 }, () => ({ source: src })) }, 'bot'), /at most 50/);
    const p = books.propose({ ...base, cites: [{ source: src, quote: 'Customer deposit' }] }, 'bot');
    assert.equal(p.entry.cites[0]?.quoteChecked, true);
  });

  it('records quotes on PDF sources as unchecked', () => {
    const { books, dir, src } = smallBooks();
    const pdf = join(dir, 'r.pdf');
    writeFileSync(pdf, '%PDF-1.7 synthetic');
    const s = books.addSource({ path: pdf }, 'alex');
    const p = books.propose({ ...rentDraft(src), cites: [{ source: s.displayNo, page: 3, quote: 'anything' }] }, 'bot');
    assert.equal(p.entry.cites[0]?.quoteChecked, false);
  });

  it('batch() records all writes or none', () => {
    const { books, src } = smallBooks();
    assert.throws(() => books.batch(() => {
      books.propose(rentDraft(src), 'bot');
      books.propose({ ...rentDraft(src), memo: '' }, 'bot');
    }));
    assert.equal(books.proposals('all').length, 0);
    assert.ok(books.verify().ok);
  });
});

describe('reversals', () => {
  it('a reversal negates an entry exactly and restores balances', () => {
    const { books, src } = smallBooks();
    const n = postVia(books, rentDraft(src));
    const draft = books.draftReversal(n, { date: '2025-01-31' });
    assert.equal(draft.kind, 'reversing');
    postVia(books, draft);
    assert.equal(books.trialBalance().rows.length, 0);
    assert.throws(() => books.propose(books.draftReversal(n, { date: '2025-02-01' }), 'bot'), /already reversed/);
    assert.ok(books.verify().ok);
  });

  it('refuses reversals that do not match or point nowhere', () => {
    const { books, src } = smallBooks();
    const n = postVia(books, rentDraft(src));
    const d = books.draftReversal(n, { date: '2025-01-31', memo: 'undo' });
    assert.throws(() => books.propose({ ...d, lines: [{ account: '6100', amountCents: -1n }, { account: '1000', amountCents: 1n }] }, 'bot'), /negate every line/);
    assert.throws(() => books.propose({ ...d, reversesEntry: 77 }, 'bot'), /not a posted entry/);
    assert.throws(() => books.propose({ ...rentDraft(src), reversesEntry: n }, 'bot'), /reversing entry must name/);
    assert.throws(() => books.propose({ ...rentDraft(src), kind: 'reversing' }, 'bot'), /reversing entry must name/);
    assert.throws(() => books.draftReversal(42, { date: '2025-01-31' }), { code: 'NOT_FOUND' });
  });
});

describe('reports', () => {
  it('trial balance and general ledger, with as-of and date ranges', () => {
    const { books, src } = smallBooks();
    postVia(books, rentDraft(src, 100_000n, '2025-01-03'));
    postVia(books, { ...rentDraft(src), date: '2025-01-10', memo: 'Deposit', lines: [{ account: '1000', amountCents: 250_000n }, { account: '4000', amountCents: -250_000n }], cites: [{ source: src, line: 3, quote: 'Customer deposit' }] });
    postVia(books, rentDraft(src, 100_000n, '2025-02-03'));
    const tb = books.trialBalance();
    assert.ok(tb.balanced);
    assert.equal(tb.totalDebitCents, 250_000n);
    assert.equal(tb.rows.find((r) => r.account === '1000')?.balanceCents, 50_000n);
    const jan = books.trialBalance({ asOf: '2025-01-31' });
    assert.equal(jan.rows.find((r) => r.account === '6100')?.debitCents, 100_000n);
    const gl = books.generalLedger({ account: '1000', from: '2025-01-05', to: '2025-12-31' });
    assert.equal(gl[0]?.openingCents, -100_000n);
    assert.equal(gl[0]?.lines.length, 2);
    assert.equal(gl[0]?.closingCents, 50_000n);
    assert.equal(books.generalLedger().length, 3);
    assert.throws(() => books.generalLedger({ account: '9999' }), { code: 'NOT_FOUND' });
    assert.throws(() => books.trialBalance({ asOf: 'soon' }), { code: 'INVALID_INPUT' });
  });

  it('a signed trial balance goes stale when a back-dated entry changes it', () => {
    const { books, src } = smallBooks();
    postVia(books, rentDraft(src, 100_000n, '2025-01-03'));
    const ref = 'tb:2025-01-31';
    books.sign({ subject: ref, role: 'reviewer', statement: 'January reviewed', contentHash: books.subject(ref).contentHash }, 'alex');
    assert.equal(books.signoffs(ref)[0]?.current, true);
    postVia(books, rentDraft(src, 5_000n, '2025-01-15'));
    assert.equal(books.signoffs(ref)[0]?.current, false);
    const r = books.verify();
    assert.ok(r.ok, 'stale is a warning, not tampering');
    assert.deepEqual(r.warnings.map((w) => w.code), ['SIGNOFF_STALE']);
  });
});

describe('key-signed sign-offs', () => {
  it('a person with a registered key must sign with it, and the signature verifies', () => {
    const { books, src } = smallBooks();
    const { publicKey, privateKey } = generateKeyPairSync('ed25519');
    const other = generateKeyPairSync('ed25519');
    books.addActor({ handle: 'kim', kind: 'human', displayName: 'Kim Keyholder', publicKey: publicKey.export({ format: 'pem', type: 'spki' }).toString() });
    const p = books.propose(rentDraft(src), 'bot');
    const subject = `proposal:${p.id}`;
    const base = { subject, role: 'approver' as const, statement: 'ok', contentHash: p.contentHash };
    assert.throws(() => books.sign(base, 'kim'), /must be signed with it/);
    assert.throws(() => books.sign({ ...base, privateKey: other.privateKey }, 'kim'), /does not match/);
    assert.throws(() => books.sign({ ...base, privateKey }, 'alex'), /no registered public key/);
    const s = books.sign({ ...base, privateKey }, 'kim');
    assert.ok(s.signed);
    books.post(p.id, 'kim');
    assert.ok(books.verify().ok);
  });
});

describe('clock', () => {
  it('refuses a clock that does not return ISO UTC', () => {
    const dir = tempDir();
    assert.throws(() => Books.create(join(dir, 'b.sqlite'), { name: 'x' }, { clock: () => 'yesterday' }), { code: 'INVALID_INPUT' });
    assert.ok(!existsSync(join(dir, 'b.sqlite')), 'a failed create leaves no file behind');
    Books.create(join(dir, 'b.sqlite'), { name: 'x' }).close();
  });

  it('same inputs and clock give the same chain head', () => {
    const heads = [1, 2].map(() => {
      const b = Books.create(join(tempDir(), 'b.sqlite'), { name: 'Same' }, { clock: counterClock() });
      b.addActor({ handle: 'a', kind: 'human', displayName: 'A' });
      const h = b.head().hash;
      b.close();
      return h;
    });
    assert.equal(heads[0], heads[1]);
  });
});

