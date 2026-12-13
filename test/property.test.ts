import { copyFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, it } from 'node:test';
import fc from 'fast-check';
import { Books } from '../src/core/index.ts';
import { postVia, smallBooks, tamper } from './helpers.ts';

const RUNS = Number(process.env.SA_PROPERTY_RUNS ?? 40);
const ACCOUNTS = ['1000', '4000', '6100'];

const amount = fc.bigInt({ min: 1n, max: 10n ** 12n });
/** A balanced entry: n-1 random lines plus one line that brings the total to zero. */
const entry = fc.tuple(fc.array(fc.tuple(fc.constantFrom(...ACCOUNTS), amount, fc.boolean()), { minLength: 1, maxLength: 4 }), fc.constantFrom(...ACCOUNTS), fc.integer({ min: 1, max: 28 }))
  .map(([parts, closer, day]) => {
    const lines = parts.map(([account, a, neg]) => ({ account, amountCents: neg ? -a : a }));
    const net = lines.reduce((t, l) => t + l.amountCents, 0n);
    if (net !== 0n) lines.push({ account: closer, amountCents: -net });
    else lines.push({ account: closer, amountCents: 1n }, { account: closer, amountCents: -1n });
    return { lines, date: `2025-01-${String(day).padStart(2, '0')}` };
  });

describe('properties', () => {
  it('any sequence of balanced entries gives a balanced trial balance and a clean replay', () => {
    fc.assert(fc.property(fc.array(entry, { minLength: 1, maxLength: 8 }), (entries) => {
      const { books, src } = smallBooks();
      try {
        for (const e of entries) postVia(books, { date: e.date, memo: 'generated', lines: e.lines, cites: [{ source: src }] });
        const tb = books.trialBalance();
        const total = tb.rows.reduce((t, r) => t + r.balanceCents, 0n);
        return tb.balanced && total === 0n && books.verify().ok;
      } finally {
        books.close();
      }
    }), { numRuns: RUNS });
  });

  it('reversing every entry brings every balance back to zero', () => {
    fc.assert(fc.property(fc.array(entry, { minLength: 1, maxLength: 5 }), (entries) => {
      const { books, src } = smallBooks();
      try {
        const numbers = entries.map((e) => postVia(books, { date: e.date, memo: 'generated', lines: e.lines, cites: [{ source: src }] }));
        for (const n of numbers) postVia(books, books.draftReversal(n, { date: '2025-01-31' }));
        return books.trialBalance().rows.length === 0 && books.verify().ok;
      } finally {
        books.close();
      }
    }), { numRuns: Math.ceil(RUNS / 2) });
  });

  describe('any single change to the stored history is detected', () => {
    const base = (() => {
      const { books, path, src, dir } = smallBooks();
      for (let i = 1; i <= 3; i++) {
        postVia(books, { date: `2025-01-0${i}`, memo: `entry ${i}`, lines: [{ account: '6100', amountCents: BigInt(i * 1000) }, { account: '1000', amountCents: BigInt(-i * 1000) }], cites: [{ source: src, line: 2, quote: 'Rent' }] });
      }
      const rows = books.head().seq;
      books.close();
      return { path, dir, rows };
    })();
    let n = 0;
    const copy = (): string => {
      const p = join(base.dir, `copy-${n++}.sqlite`);
      copyFileSync(base.path, p);
      return p;
    };
    const failsVerify = (p: string): boolean => {
      const b = Books.open(p);
      try {
        return !b.verify().ok;
      } finally {
        b.close();
      }
    };

    it('a changed character in any journal field', () => {
      const field = fc.constantFrom('payload', 'ts', 'ref', 'type');
      fc.assert(fc.property(fc.integer({ min: 1, max: base.rows }), field, fc.nat(), fc.integer({ min: 33, max: 126 }), (seq, col, pos, code) => {
        const p = copy();
        let changed = false;
        tamper(p, (db) => {
          const v = String(db.prepare(`SELECT ${col} AS v FROM journal WHERE seq = ?`).get(seq)?.v);
          const i = pos % v.length;
          const ch = String.fromCharCode(code);
          if (v[i] === ch) return;
          changed = true;
          db.prepare(`UPDATE journal SET ${col} = ? WHERE seq = ?`).run(v.slice(0, i) + ch + v.slice(i + 1), seq);
        });
        return !changed || failsVerify(p);
      }), { numRuns: RUNS * 2 });
    });

    it('a flipped bit in any stored hash', () => {
      fc.assert(fc.property(fc.integer({ min: 1, max: base.rows }), fc.constantFrom('hash', 'prev_hash'), fc.integer({ min: 0, max: 255 }), (seq, col, bit) => {
        const p = copy();
        tamper(p, (db) => {
          const v = Buffer.from(db.prepare(`SELECT ${col} AS v FROM journal WHERE seq = ?`).get(seq)?.v as Uint8Array);
          v[bit >> 3] = (v[bit >> 3] ?? 0) ^ (1 << (bit & 7));
          db.prepare(`UPDATE journal SET ${col} = ? WHERE seq = ?`).run(v, seq);
        });
        return failsVerify(p);
      }), { numRuns: RUNS });
    });

    it('deleting any journal row except the newest', () => {
      fc.assert(fc.property(fc.integer({ min: 1, max: base.rows - 1 }), (seq) => {
        const p = copy();
        tamper(p, (db) => db.prepare('DELETE FROM journal WHERE seq = ?').run(seq));
        return failsVerify(p);
      }), { numRuns: RUNS });
    });

    it('deleting any domain row', () => {
      const db = new DatabaseSync(base.path);
      const targets: [string, number][] = [];
      for (const t of ['actors', 'accounts', 'source_docs', 'proposals', 'signoffs', 'entries']) {
        for (const r of db.prepare(`SELECT id FROM ${t}`).all()) targets.push([t, Number(r.id)]);
      }
      db.close();
      fc.assert(fc.property(fc.constantFrom(...targets), ([t, id]) => {
        const p = copy();
        tamper(p, (d) => d.prepare(`DELETE FROM ${t} WHERE id = ?`).run(id));
        return failsVerify(p);
      }), { numRuns: RUNS });
    });
  });
});

