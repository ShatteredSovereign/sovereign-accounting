/**
 * Regression tests for P0-3 (clean ENOENT/JSON errors & EPIPE handling),
 * P1-2 (package version 0.1.0 in CLI & Portable Exchange producerVersion),
 * and P1-4 (sa --help documents exchange + helpful sa exchange usage errors).
 */
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { installBrokenPipeHandler, packageVersion } from '../../src/cli/context.ts';
import { main } from '../../src/cli/main.ts';

async function runSa(argv: readonly string[]): Promise<{ code: number; out: string; err: string }> {
  const out: string[] = [];
  const err: string[] = [];
  const code = await main(argv, {
    out: (t) => out.push(t),
    err: (t) => err.push(t),
    interactive: false,
    prompt: () => Promise.resolve(''),
  });
  return { code, out: out.join('\n'), err: err.join('\n') };
}

describe('sa CLI hardening (P0-3, P1-2, P1-4)', () => {
  it('P0-3: sa exchange import-aje / import-handoff / export-aje return clean error on missing or malformed files (no ENOENT stack trace)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'sa-p03-'));
    try {
      const missing = join(dir, 'does-not-exist.json');
      for (const sub of ['import-aje', 'import-handoff', 'export-aje']) {
        const res = await runSa(['exchange', sub, missing]);
        assert.equal(res.code, 2, `expected exit 2 for exchange ${sub} on missing file`);
        assert.ok(res.err.includes('file not found'), `expected clean file not found message for ${sub}, got: ${res.err}`);
        assert.ok(!res.err.includes('at lstatSync'), 'must not leak raw stack trace');
      }

      const malformed = join(dir, 'bad.json');
      writeFileSync(malformed, '{ broken json');
      const badJson = await runSa(['exchange', 'export-aje', malformed]);
      assert.equal(badJson.code, 2);
      assert.ok(badJson.err.includes('is not valid JSON'));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('P0-3: installBrokenPipeHandler exits cleanly on EPIPE and rethrows non-EPIPE errors', () => {
    const emitter = new EventEmitter();
    let exited = false;
    installBrokenPipeHandler(emitter, () => { exited = true; });
    const epipe = Object.assign(new Error('write EPIPE'), { code: 'EPIPE' });
    emitter.emit('error', epipe);
    assert.equal(exited, true);

    const other = Object.assign(new Error('boom'), { code: 'EIO' });
    assert.throws(() => emitter.emit('error', other), /boom/);
  });

  it('P1-2: package.json version is 0.1.0 and Portable Exchange stamps producerVersion 0.1.0', async () => {
    const pkg = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')) as { version: string };
    assert.equal(pkg.version, '0.1.0');
    assert.equal(packageVersion(), '0.1.0');

    const dir = mkdtempSync(join(tmpdir(), 'sa-p12-'));
    try {
      const booksDir = join(dir, 'demo');
      assert.equal((await runSa(['example', booksDir])).code, 0);
      const handoff = join(dir, 'handoff.json');
      const exp = await runSa(['exchange', 'export-handoff', '--books', join(booksDir, 'books.sqlite'), '--out', handoff]);
      assert.equal(exp.code, 0);
      const envelope = JSON.parse(readFileSync(handoff, 'utf8')) as { producerVersion: string };
      assert.equal(envelope.producerVersion, '0.1.0');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('P1-4: sa --help documents exchange and bad exchange invocations print focused exchange usage', async () => {
    const help = await runSa(['--help']);
    assert.equal(help.code, 0);
    assert.ok(help.out.includes('exchange export-handoff'));
    assert.ok(help.out.includes('exchange import-aje'));

    const bare = await runSa(['exchange']);
    assert.equal(bare.code, 2);
    assert.ok(bare.err.includes('Usage: sa exchange <subcommand>'));
    assert.ok(!bare.err.includes('unknown command: exchange'));

    const badSub = await runSa(['exchange', 'bogus']);
    assert.equal(badSub.code, 2);
    assert.ok(badSub.err.includes('unknown exchange subcommand: bogus'));
    assert.ok(badSub.err.includes('Usage: sa exchange <subcommand>'));

    const badFlag = await runSa(['exchange', '--bogus-flag']);
    assert.equal(badFlag.code, 2);
    assert.ok(badFlag.err.includes('Usage: sa exchange <subcommand>'));
    assert.ok(!badFlag.err.includes('unknown command: exchange'));
  });
});
