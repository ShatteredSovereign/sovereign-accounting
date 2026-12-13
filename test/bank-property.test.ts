/**
 * Property tests for the CSV reader and the bank parser: whatever a generator writes in any of the
 * supported shapes, the parser must read back the exact cents, dates, descriptions and line numbers.
 */
import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';
import fc from 'fast-check';
import { formatMoney } from '../src/core/money.ts';
import { readCsv } from '../src/core/csv.ts';
import { parseBankAmount, parseBankCsv } from '../src/intake/index.ts';

const RUNS = Number(process.env.SA_PROPERTY_RUNS ?? 60);

const cents = fc.bigInt({ min: -(10n ** 13n), max: 10n ** 13n }).filter((c) => c !== 0n);
const date = fc.date({ min: new Date('2000-01-01T00:00:00Z'), max: new Date('2099-12-31T00:00:00Z'), noInvalidDate: true }).map((d) => d.toISOString().slice(0, 10));
// Descriptions with the characters that break naive CSV code: commas, quotes, line breaks, accents.
const description = fc.string({ unit: fc.constantFrom('A', 'b', ' ', ',', '"', '\n', 'é', '#', '-', '1', "'"), minLength: 1, maxLength: 30 })
  .map((s) => s.replace(/\s+/g, ' ').trim())
  .filter((s) => s !== '' && !/^[=+\-@]/.test(s));

function quote(s: string): string {
  return '"' + s.replaceAll('"', '""') + '"';
}

/** The ways banks print an amount, all of which must read back to the same cents. */
function variants(c: bigint): string[] {
  const neg = c < 0n;
  const abs = formatMoney(neg ? -c : c);
  const grouped = formatMoney(neg ? -c : c, { grouping: true });
  return neg
    ? ['-' + abs, '-' + grouped, '-$' + grouped, '$-' + abs, '(' + grouped + ')', '($' + grouped + ')', abs + '-']
    : [abs, grouped, '$' + grouped, '+' + abs, abs.replace(/\.00$/, '')];
}

describe('properties: CSV reader', () => {
  it('reads back any grid of fields written with RFC 4180 quoting, with either line ending', () => {
    const field = fc.string({ unit: fc.constantFrom('a', ',', '"', '\n', '\r\n', ' ', 'é'), maxLength: 12 });
    fc.assert(fc.property(fc.array(fc.array(field, { minLength: 1, maxLength: 5 }), { minLength: 1, maxLength: 8 }), fc.constantFrom('\n', '\r\n'), fc.boolean(), (grid, eol, bom) => {
      // A record of one empty field is indistinguishable from a blank line; give it content.
      const rows = grid.map((r) => (r.length === 1 && r[0] === '' ? ['x'] : r));
      const text = (bom ? '\uFEFF' : '') + rows.map((r) => r.map(quote).join(',')).join(eol) + eol;
      assert.deepEqual(readCsv(text).map((r) => r.fields), rows);
    }), { numRuns: RUNS });
  });
});

describe('properties: bank amounts', () => {
  it('every printed form of an amount reads back to the exact cents', () => {
    fc.assert(fc.property(cents, (c) => {
      for (const v of variants(c)) assert.equal(parseBankAmount(v), c, v);
    }), { numRuns: RUNS * 5 });
  });

  it('never accepts three decimals', () => {
    fc.assert(fc.property(fc.bigInt({ min: 0n, max: 10n ** 9n }), fc.integer({ min: 1, max: 9 }), (whole, d) => {
      assert.throws(() => parseBankAmount(String(whole) + '.12' + String(d)));
    }), { numRuns: RUNS });
  });
});

describe('properties: bank CSV files', () => {
  const row = fc.record({ date, description, cents });
  it('signed-amount files: exact cents, dates, descriptions and line numbers in any shape', () => {
    fc.assert(fc.property(fc.array(row, { minLength: 1, maxLength: 25 }), fc.constantFrom('\n', '\r\n'), fc.boolean(), fc.nat(), (rows, eol, bom, pick) => {
      const lines = ['Date,Description,Amount', ...rows.map((r) => {
        const v = variants(r.cents);
        return r.date + ',' + quote(r.description) + ',' + quote(v[pick % v.length] ?? '');
      })];
      const st = parseBankCsv(Buffer.from((bom ? '\uFEFF' : '') + lines.join(eol) + eol, 'utf8'));
      assert.equal(st.errorCount, 0, JSON.stringify(st.errors));
      assert.deepEqual(st.rows.map((r) => r.amountCents), rows.map((r) => r.cents));
      assert.deepEqual(st.rows.map((r) => r.date), rows.map((r) => r.date));
      assert.deepEqual(st.rows.map((r) => r.description), rows.map((r) => r.description));
      // Line numbers count physical lines, so a description with a line break shifts later rows.
      let line = 2;
      st.rows.forEach((r, i) => {
        assert.equal(r.line, line);
        line += 1 + ((rows[i]?.description ?? '').match(/\n/g)?.length ?? 0);
      });
      const net = rows.reduce((t, r) => t + r.cents, 0n);
      assert.equal(st.checks.netCents, net.toString());
    }), { numRuns: RUNS });
  });

  it('money-out / money-in files and running balances tie, oldest-first or newest-first', () => {
    fc.assert(fc.property(fc.array(row, { minLength: 2, maxLength: 25 }), fc.bigInt({ min: 0n, max: 10n ** 12n }), fc.boolean(), (rows, opening, newestFirst) => {
      let bal = opening;
      const body = rows.map((r) => {
        bal += r.cents;
        const abs = formatMoney(r.cents < 0n ? -r.cents : r.cents);
        return [r.date, quote(r.description), r.cents < 0n ? abs : '', r.cents > 0n ? abs : '', formatMoney(bal)].join(',');
      });
      if (newestFirst) body.reverse();
      const st = parseBankCsv(Buffer.from(['Date,Description,Withdrawals,Deposits,Balance', ...body].join('\n') + '\n'), { dateOrder: 'ymd' });
      assert.equal(st.errorCount, 0);
      const want = rows.map((r) => r.cents);
      if (newestFirst) want.reverse();
      assert.deepEqual(st.rows.map((r) => r.amountCents), want);
      assert.equal(st.checks.balance.status, 'tied');
      assert.equal(st.checks.balance.order, newestFirst ? 'newest_first' : 'oldest_first');
      assert.equal(st.checks.balance.openingCents, opening.toString());
      assert.equal(st.checks.balance.closingCents, bal.toString());
    }), { numRuns: RUNS });
  });

  it('random bytes never crash the parser: it returns a statement or refuses with INVALID_INPUT', () => {
    fc.assert(fc.property(fc.uint8Array({ maxLength: 400 }), (bytes) => {
      try {
        parseBankCsv(bytes);
      } catch (err) {
        assert.equal((err as { code?: string }).code, 'INVALID_INPUT', String(err));
      }
    }), { numRuns: RUNS * 3 });
  });

  it('random text after a valid header never crashes and never invents a row from an error', () => {
    const junk = fc.string({ unit: fc.constantFrom('2025-01-01', ',', '"', '\n', '1.00', '-', '$', 'x', '(', ')', ' '), maxLength: 60 });
    fc.assert(fc.property(junk, (tail) => {
      try {
        const st = parseBankCsv(Buffer.from('Date,Description,Amount\n' + tail));
        for (const r of st.rows) assert.notEqual(r.amountCents, 0n);
      } catch (err) {
        assert.equal((err as { code?: string }).code, 'INVALID_INPUT', String(err));
      }
    }), { numRuns: RUNS * 3 });
  });
});
