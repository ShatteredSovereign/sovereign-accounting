import { strict as assert } from 'node:assert';
import { existsSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { main, type Io } from '../../src/cli/main.ts';
import { importClientBooksHandoff, importCpaAjeReturn } from '../../src/exchange/index.ts';
import { tempDir } from '../helpers.ts';

function io(): Io & { text: () => string; errText: () => string } {
  const out: string[] = [];
  const err: string[] = [];
  return {
    out: (t) => out.push(t),
    err: (t) => err.push(t),
    interactive: false,
    prompt: () => Promise.resolve(''),
    text: () => out.join('\n'),
    errText: () => err.join('\n'),
  };
}

async function sa(args: string[]): Promise<{ code: number; out: string; err: string }> {
  const o = io();
  const code = await main(args, o);
  return { code, out: o.text(), err: o.errText() };
}

describe('exchange CLI', () => {
  it('exports a handoff from books, imports it, exports and imports a CPA AJE return', async () => {
    const dir = tempDir();
    assert.equal((await sa(['example', join(dir, 'demo')])).code, 0);
    const books = join(dir, 'demo', 'books.sqlite');
    const handoff = join(dir, 'handoff.json');
    const exp = await sa(['exchange', 'export-handoff', '--books', books, '--out', handoff, '--year', '2025', '--date', '2026-01-10']);
    assert.equal(exp.code, 0, exp.err);
    assert.match(exp.out, /Exported client books handoff/);
    const imported = importClientBooksHandoff(readFileSync(handoff, 'utf8'));
    assert.ok(imported.journalEntries.length > 0);
    assert.equal(imported.envelope.exportedAt, '2026-01-10T00:00:00Z');
    assert.equal(imported.envelope.fiscalYear, 2025);

    const imp = await sa(['exchange', 'import-handoff', handoff, '--json']);
    assert.equal(imp.code, 0, imp.err);
    assert.equal(JSON.parse(imp.out).journalEntries.length, imported.journalEntries.length);

    const accounts = imported.accounts.map((a) => a.number);
    const [a0, a1] = [accounts[0] ?? '', accounts[1] ?? ''];
    const spec = join(dir, 'ajes.json');
    writeFileSync(spec, JSON.stringify({
      entityName: imported.envelope.entityName,
      accounts: imported.accounts,
      adjustingEntries: [{ id: 'aje-cli-1', date: '2025-12-31', memo: 'CLI AJE', lines: [{ account: a0, amountCents: '100' }, { account: a1, amountCents: '-100' }] }],
      priorYearLock: { lockedThroughDate: '2025-12-31', lockedBy: 'cpa', reason: 'filed' },
    }));
    const ret = join(dir, 'aje-return.json');
    const exAje = await sa(['exchange', 'export-aje', spec, '--out', ret]);
    assert.equal(exAje.code, 0, exAje.err);
    const clientFile = join(dir, 'client.json');
    writeFileSync(clientFile, JSON.stringify({ journalEntries: imported.journalEntries }));
    const imAje = await sa(['exchange', 'import-aje', ret, '--client', clientFile, '--out', join(dir, 'result.json')]);
    assert.equal(imAje.code, 0, imAje.err);
    assert.match(imAje.out, /1 new AJE/);
    assert.ok(existsSync(join(dir, 'result.json')));
    const again = await sa(['exchange', 'import-aje', ret, '--file', ret]);
    assert.equal(again.code, 0, again.err);
    assert.match(again.out, /1 duplicate/);
    const direct = importCpaAjeReturn(readFileSync(ret, 'utf8'), { clientJournalEntries: imported.journalEntries });
    assert.equal(direct.resultingTrialBalance.totalDebitCents, direct.resultingTrialBalance.totalCreditCents);
  });

  it('refuses tampered files, missing arguments, bad options and symlinks with non-zero exits', async () => {
    const dir = tempDir();
    const handoff = join(dir, 'handoff.json');
    assert.equal((await sa(['example', join(dir, 'demo')])).code, 0);
    assert.equal((await sa(['exchange', 'export-handoff', '--books', join(dir, 'demo', 'books.sqlite'), '--out', handoff])).code, 0);
    const stdoutExport = await sa(['exchange', 'export-handoff', '--books', join(dir, 'demo', 'books.sqlite')]);
    assert.equal(stdoutExport.code, 0);
    const tampered = join(dir, 'tampered.json');
    writeFileSync(tampered, readFileSync(handoff, 'utf8').replace('"fiscalYear": 2025', '"fiscalYear": 2024').replace(/"fiscalYear":\s*[0-9]+/, '"fiscalYear": 1999'));
    const bad = await sa(['exchange', 'import-handoff', tampered]);
    assert.equal(bad.code, 1);
    assert.match(bad.err, /integrity check failed/);
    assert.equal((await sa(['exchange', 'import-handoff'])).code, 2);
    assert.equal((await sa(['exchange', 'import-aje'])).code, 2);
    assert.equal((await sa(['exchange', 'export-aje'])).code, 2);
    assert.equal((await sa(['exchange', 'export-handoff', '--books', join(dir, 'demo', 'books.sqlite'), '--year', '25'])).code, 2);
    assert.equal((await sa(['exchange', 'export-handoff', '--books', join(dir, 'demo', 'books.sqlite'), '--date', 'jan'])).code, 2);
    const link = join(dir, 'link.json');
    symlinkSync(handoff, link);
    assert.notEqual((await sa(['exchange', 'import-handoff', link])).code, 0);
    const arr = join(dir, 'arr.json');
    writeFileSync(arr, '[]');
    assert.equal((await sa(['exchange', 'export-aje', arr])).code, 2);
    const list = join(dir, 'list.json');
    writeFileSync(list, JSON.stringify({ nope: true }));
    assert.equal((await sa(['exchange', 'import-aje', handoff, '--file', list])).code, 2);
    const plain = await sa(['exchange', 'import-handoff', handoff]);
    assert.equal(plain.code, 0);
    assert.match(plain.out, /integrity OK/);
    const arrExisting = join(dir, 'existing-arr.json');
    writeFileSync(arrExisting, '[]');
    const spec = join(dir, 'ajes.json');
    writeFileSync(spec, JSON.stringify({ entityName: 'X', accounts: [], adjustingEntries: [] }));
    assert.equal((await sa(['exchange', 'export-aje', spec, '--json'])).code, 0);
  });
});
