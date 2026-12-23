import { strict as assert } from 'node:assert';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import {
  Books,
  canonicalize,
  formatMoney,
  formatRef,
  parseMoney,
  parseRef,
  SaError,
  type AccountClass,
  type Json,
} from '../src/core/index.ts';
import {
  inferDateOrder,
  parseBankCsv,
  parseBankDate,
  type DateOrder,
} from '../src/intake/index.ts';

interface ManifestCase {
  id: string;
  category: 'happy' | 'edge' | 'hostile';
  description: string;
  input: string;
  expected: string;
}

interface Manifest {
  conformanceVersion: string;
  suite: string;
  cases: ManifestCase[];
}

type CaseInput =
  | { operation: 'canonical_json'; value: Json }
  | { operation: 'money'; inputs: string[] }
  | { operation: 'refs'; inputs: string[] }
  | { operation: 'bank_csv'; csv: string }
  | { operation: 'bank_dates'; parses: { text: string; order: DateOrder }[]; inferSamples: string[] }
  | {
      operation: 'books_trial_balance';
      accounts: { number: string; name: string; class: AccountClass }[];
      entries: { date: string; memo: string; lines: { account: string; amountCents: string }[] }[];
    };

const CONFORMANCE_DIR = join(import.meta.dirname, '..', 'conformance');
const manifest = JSON.parse(readFileSync(join(CONFORMANCE_DIR, 'manifest.json'), 'utf8')) as Manifest;

function runBooksCase(input: Extract<CaseInput, { operation: 'books_trial_balance' }>): unknown {
  const dir = mkdtempSync(join(tmpdir(), 'sa-conformance-'));
  let tick = 0;
  const clock = () => {
    tick += 1;
    return `2026-01-31T00:00:${String(tick).padStart(2, '0')}.000Z`;
  };
  let books: Books | undefined;
  try {
    books = Books.create(join(dir, 'books.sqlite'), { name: 'Conformance Co. (SYNTHETIC)' }, { clock });
    books.addActor({ handle: 'owner', kind: 'human', displayName: 'Owner' });
    for (const acc of input.accounts) {
      books.addAccount(acc, 'owner');
    }
    const srcFile = join(dir, 'memo.txt');
    writeFileSync(srcFile, 'synthetic conformance source\n', 'utf8');
    const src = books.addSource({ path: srcFile }, 'owner');
    for (const entry of input.entries) {
      const prop = books.propose(
        {
          date: entry.date,
          memo: entry.memo,
          lines: entry.lines.map((l) => ({ account: l.account, amountCents: BigInt(l.amountCents) })),
          cites: [{ source: src.displayNo, line: 1, quote: 'synthetic conformance source' }],
        },
        'owner',
      );
      const ref = `proposal:${prop.id}`;
      books.sign({ subject: ref, role: 'approver', statement: 'approved', contentHash: books.subject(ref).contentHash }, 'owner');
      books.post(prop.id, 'owner');
    }
    const tb = books.trialBalance({ asOf: '2026-01-31' });
    const verify = books.verify();
    return {
      ok: true,
      verifyOk: verify.ok,
      problemCount: verify.problems.length,
      trialBalance: {
        asOf: tb.asOf,
        totalDebitCents: tb.totalDebitCents.toString(),
        totalCreditCents: tb.totalCreditCents.toString(),
        rows: tb.rows.map((r) => ({
          number: r.account,
          name: r.name,
          class: r.class,
          normal: r.normal,
          balanceCents: r.balanceCents.toString(),
        })),
      },
    };
  } catch (err) {
    if (err instanceof SaError) {
      return { ok: false, code: err.code };
    }
    throw err;
  } finally {
    books?.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

describe('JSON conformance suite', () => {
  it('loads a valid v1.0 manifest with all categories covered', () => {
    assert.equal(manifest.conformanceVersion, '1.0');
    assert.equal(manifest.suite, 'sovereign-accounting');
    const categories = new Set(manifest.cases.map((c) => c.category));
    assert.equal(categories.has('happy'), true);
    assert.equal(categories.has('edge'), true);
    assert.equal(categories.has('hostile'), true);
  });

  for (const entry of manifest.cases) {
    it(`[${entry.category}] ${entry.id}: ${entry.description}`, () => {
      const input = JSON.parse(readFileSync(join(CONFORMANCE_DIR, entry.input), 'utf8')) as CaseInput;
      const expected = JSON.parse(readFileSync(join(CONFORMANCE_DIR, entry.expected), 'utf8')) as unknown;

      if (input.operation === 'canonical_json') {
        assert.deepEqual({ canonical: canonicalize(input.value) }, expected);
        return;
      }

      if (input.operation === 'money') {
        const results = input.inputs.map((raw) => {
          try {
            const cents = parseMoney(raw);
            return { input: raw, ok: true, cents: cents.toString(), formatted: formatMoney(cents) };
          } catch (err) {
            if (err instanceof SaError) return { input: raw, ok: false, code: err.code };
            throw err;
          }
        });
        assert.deepEqual({ results }, expected);
        return;
      }

      if (input.operation === 'refs') {
        const results = input.inputs.map((raw) => {
          try {
            const parsed = parseRef(raw);
            return { input: raw, ok: true, formatted: formatRef(parsed) };
          } catch (err) {
            if (err instanceof SaError) return { input: raw, ok: false, code: err.code };
            throw err;
          }
        });
        assert.deepEqual({ results }, expected);
        return;
      }

      if (input.operation === 'bank_csv') {
        try {
          const st = parseBankCsv(Buffer.from(input.csv, 'utf8'));
          assert.deepEqual(
            {
              ok: true,
              rows: st.rows.map((r) => ({
                line: r.line,
                date: r.date,
                description: r.description,
                amountCents: r.amountCents.toString(),
              })),
              errorCount: st.errors.length,
              balanceStatus: st.checks.balance.status,
            },
            expected,
          );
        } catch (err) {
          if (err instanceof SaError) {
            assert.deepEqual({ ok: false, code: err.code }, expected);
            return;
          }
          throw err;
        }
        return;
      }

      if (input.operation === 'bank_dates') {
        const parsed = input.parses.map((p) => parseBankDate(p.text, p.order));
        const inferred = inferDateOrder(input.inferSamples);
        assert.deepEqual({ parsed, inferred }, expected);
        return;
      }

      assert.deepEqual(runBooksCase(input), expected);
    });
  }
});
