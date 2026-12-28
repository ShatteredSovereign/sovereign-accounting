import { strict as assert } from 'node:assert';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { main, type Io } from '../src/cli/main.ts';
import { envelopeFromJson } from '../src/core/audit-envelope.ts';
import { parseAjeV1Payload } from '../src/core/aje-v1.ts';
import { entryAgeDays } from '../src/core/close-exceptions.ts';
import { evaluateDateGuardrails } from '../src/core/close-guardrails.ts';
import { serializeRedactedPacket } from '../src/core/packet-redact.ts';
import { profitAndLossIsClosed, resolveRetainedEarningsAccount } from '../src/core/year-end-close.ts';
import { Books } from '../src/core/index.ts';
import { postVia, rentDraft, smallBooks, tempDir } from './helpers.ts';

function io(): { x: Io; out: string[]; err: string[] } {
  const out: string[] = [];
  const err: string[] = [];
  return {
    out,
    err,
    x: { out: (t) => out.push(t), err: (t) => err.push(t), interactive: false, prompt: () => Promise.resolve('') },
  };
}

async function sa(args: string[]): Promise<{ code: number; out: string; err: string }> {
  const o = io();
  const code = await main(args, o.x);
  return { code, out: o.out.join('\n'), err: o.err.join('\n') };
}

describe('close guardrail branch coverage', () => {
  it('rejects malformed AJE payloads, envelopes, and retained-earnings lookups', () => {
    assert.throws(() => parseAjeV1Payload(null), /JSON object/);
    assert.throws(() => parseAjeV1Payload({ schemaVersion: 'nope', ajes: [] }), /schemaVersion/);
    assert.throws(() => parseAjeV1Payload({ schemaVersion: 'sovereign.accounting.aje.v1', ajes: [] }), /non-empty/);
    assert.throws(() => parseAjeV1Payload({
      schemaVersion: 'sovereign.accounting.aje.v1',
      ajes: [{ id: 'A', date: '2026-01-01', memo: 'x', lines: [{ account: '1000', amountCents: '1' }] }],
    }), /two lines/);
    assert.throws(() => parseAjeV1Payload({
      schemaVersion: 'sovereign.accounting.aje.v1',
      ajes: [{ id: 'A', date: '2026-01-01', memo: 'x', lines: [{ account: '1000', amountCents: 1 }, { account: '2000', amountCents: '-1' }] }],
    }), /integer-cent/);
    assert.throws(() => parseAjeV1Payload({
      schemaVersion: 'sovereign.accounting.aje.v1',
      ajes: [{ id: 'A', date: '2026-01-01', memo: 'x', lines: [{ account: '1000', amountCents: '0' }, { account: '2000', amountCents: '0' }] }],
    }), /non-zero/);
    assert.throws(() => parseAjeV1Payload({
      schemaVersion: 'sovereign.accounting.aje.v1',
      ajes: [{ id: 'A', date: '2026-01-01', memo: 'x', lines: [{ account: '1000', amountCents: '5' }, { account: '2000', amountCents: '-4' }] }],
    }), /balance/);
    const parsed = parseAjeV1Payload({
      schemaVersion: 'sovereign.accounting.aje.v1',
      clientId: '  ',
      ajes: [{
        id: 'AJE-2', date: '2026-01-31', memo: 'ok',
        lines: [{ account: '6100', amountCents: '10', memo: ' util ' }, { account: '2000', amountCents: '-10' }],
        cites: [{ source: 'S-0001', page: 1, line: 2, quote: 'x' }],
      }],
    });
    assert.equal(parsed.clientId, null);
    assert.throws(() => envelopeFromJson(null), /JSON object/);
    assert.equal(envelopeFromJson({ review_status: 'posted', linked_record_ids: ['a', 1] }).review_status, 'posted');
    assert.throws(() => envelopeFromJson({ review_status: 'nope' }), /review_status/);
    assert.throws(() => resolveRetainedEarningsAccount([{ number: '1000', name: 'Cash', class: 'A' }], '9999'), /no account/);
    assert.throws(() => resolveRetainedEarningsAccount([{ number: '1000', name: 'Cash', class: 'A' }], '1000'), /not equity/);
    assert.equal(resolveRetainedEarningsAccount([{ number: '3100', name: 'Equity', class: 'E' }]), '3100');
    assert.throws(() => resolveRetainedEarningsAccount([{ number: '3000', name: 'Capital', class: 'E' }]), /retained earnings/);
    assert.equal(profitAndLossIsClosed({ asOf: null, balanced: true, totalDebitCents: 0n, totalCreditCents: 0n, rows: [] }), true);
    assert.throws(() => evaluateDateGuardrails({ effectiveDate: '2026-01-01', recordedAt: 'bad' }), /recorded_at/);
    assert.throws(() => evaluateDateGuardrails({ effectiveDate: '2026-01-01', recordedAt: '2026-01-02T00:00:00Z', graceDays: -1 }), /graceDays/);
    assert.equal(entryAgeDays('2026-01-01', '2026-01-03T00:00:00Z'), 2);
  });

  it('redacts arrays, primitives, engagement ACL misses, and kept in-scope records', () => {
    assert.equal(serializeRedactedPacket('plain'), 'plain');
    assert.equal(serializeRedactedPacket(3), 3);
    assert.deepEqual(serializeRedactedPacket(['SSN 123-45-6789']), ['SSN [redacted-ssn]']); // data-guard: allow
    const blocked = serializeRedactedPacket({ engagement_id: 'eng-b', memo: 'ok' }, { allowedEngagementIds: ['eng-a'] });
    assert.deepEqual(blocked, { redacted: true, reason: 'out-of-acl' });
    const kept = serializeRedactedPacket({ clientId: 'c1', engagementId: 'e1', memo: 'ok', flag: true }, { allowedClientIds: ['c1'], allowedEngagementIds: ['e1'] });
    assert.deepEqual(kept, { clientId: 'c1', engagementId: 'e1', memo: 'ok', flag: true });
    const polluted = Object.create(null) as Record<string, unknown>;
    polluted.memo = 'ok';
    Object.defineProperty(polluted, '__proto__', { value: { polluted: true }, enumerable: true });
    Object.defineProperty(polluted, 'constructor', { value: { prototype: { x: 1 } }, enumerable: true });
    Object.defineProperty(polluted, 'prototype', { value: { y: 1 }, enumerable: true });
    const safe = serializeRedactedPacket(polluted as never) as Record<string, unknown>;
    assert.equal(safe.memo, 'ok');
    assert.equal(Object.hasOwn(safe, '__proto__'), false);
    assert.equal(Object.hasOwn(safe, 'constructor'), false);
    assert.equal(Object.hasOwn(safe, 'prototype'), false);
    assert.equal((Object.prototype as { polluted?: boolean }).polluted, undefined);
  });

  it('covers packet readers, reopen exceptions, tax-handoff lock prompt, and CLI text paths', async () => {
    const { books, path, src, dir } = smallBooks();
    books.addAccount({ number: '3100', name: 'Retained Earnings', class: 'E' }, 'alex');
    books.addAccount({ number: '2000', name: 'Accrued', class: 'L' }, 'alex');
    postVia(books, rentDraft(src, 15_000n, '2025-06-01'));
    const report = books.closeExceptions();
    assert.ok(report.unclosedPriorYears.some((y) => y.year === '2025'));
    books.closePeriod({ throughDate: '2025-12-31', reason: 'lock' }, 'alex');
    books.reopenPeriod({ newClosedThrough: null, reason: 'reopen for review' }, 'alex');
    assert.equal(books.closeExceptions().periodReopenings.length, 1);
    const proposed = books.propose(rentDraft(src), 'bot');
    assert.ok(proposed.packetId);
    books.close();

    const textEx = await sa(['close-exceptions', '--books', path]);
    assert.equal(textEx.code, 0, textEx.err);
    assert.match(textEx.out, /Close exceptions/);

    const ajePath = join(dir, 'aje.json');
    writeFileSync(ajePath, JSON.stringify({
      schemaVersion: 'sovereign.accounting.aje.v1',
      ajes: [{
        id: 'AJE-9', date: '2026-01-15', memo: 'CLI AJE',
        lines: [{ account: '6100', amountCents: '2500' }, { account: '2000', amountCents: '-2500' }],
      }],
    }));
    const missingFile = await sa(['import-aje-v1', '--books', path, '--as', 'bot', '--source', src]);
    assert.equal(missingFile.code, 2);
    const imported = await sa(['import-aje-v1', ajePath, '--books', path, '--as', 'bot', '--source', src]);
    assert.equal(imported.code, 0, imported.err);
    assert.match(imported.out, /Imported 1 AJE/);

    const handoff = await sa(['tax-handoff', '--books', path, '--tax-year', '2025']);
    assert.equal(handoff.code, 0, handoff.err);
    assert.match(handoff.err, /not locked through 2025-12-31/);
    const locked = await sa(['tax-handoff', '--books', path, '--tax-year', '2025', '--lock', '--as', 'alex', '--reason', 'filed']);
    assert.equal(locked.code, 0, locked.err);

    const opened = Books.open(path);
    assert.equal(opened.periodLock().closedThrough, '2025-12-31');
    opened.close();
  });

  it('refuses auto-reverse on a reversing entry and a reverse date that is not after the accrual', () => {
    const { books, src } = smallBooks();
    books.addAccount({ number: '2000', name: 'Accrued', class: 'L' }, 'alex');
    const n = postVia(books, rentDraft(src));
    assert.throws(() => books.propose({
      ...books.draftReversal(n, { date: '2025-02-01' }),
      autoReverse: true,
    }, 'bot'), /cannot itself auto-reverse/);
    assert.throws(() => books.propose({
      date: '2025-12-31',
      memo: 'bad reverse date',
      autoReverse: true,
      reverseDate: '2025-12-31',
      lines: [{ account: '6100', amountCents: 100n }, { account: '2000', amountCents: -100n }],
      cites: [{ source: src }],
    }, 'bot'), /after the accrual/);
    books.close();
  });

  it('reuses a year-end workpaper source on a second close plan and reads packets by id', () => {
    const dir = tempDir();
    const path = join(dir, 'books.sqlite');
    const books = Books.create(path, { name: 'Close Twice' }, { clock: () => '2026-03-01T00:00:00.000Z' });
    books.addActor({ handle: 'alex', kind: 'human', displayName: 'Alex' });
    books.addAccount({ number: '1000', name: 'Cash', class: 'A' }, 'alex');
    books.addAccount({ number: '4000', name: 'Sales', class: 'R' }, 'alex');
    books.addAccount({ number: '3100', name: 'Retained Earnings', class: 'E' }, 'alex');
    const file = join(dir, 'sale.txt');
    writeFileSync(file, 'sale 10.00\n');
    const src = books.addSource({ path: file }, 'alex').displayNo;
    const sale = books.propose({
      date: '2026-02-01', memo: 'sale',
      lines: [{ account: '1000', amountCents: 1_000n }, { account: '4000', amountCents: -1_000n }],
      cites: [{ source: src }],
    }, 'alex');
    const saleRef = `proposal:${String(sale.id)}`;
    books.sign({ subject: saleRef, role: 'approver', statement: 'ok', contentHash: books.subject(saleRef).contentHash }, 'alex');
    books.post(sale.id, 'alex');
    const first = books.proposeYearEndClose({ throughDate: '2026-02-28', retainedEarningsAccount: '3100' }, 'alex');
    const second = books.proposeYearEndClose({ throughDate: '2026-02-28', retainedEarningsAccount: '3100' }, 'alex');
    assert.ok(first.proposal && second.proposal);
    assert.equal(first.source, second.source);
    const packet = books.packet(first.proposal.id);
    assert.ok(packet);
    assert.equal(books.packet(9999), null);
    books.close();
  });

  it('reads a packet with no reverse date and lists the year-end milestone snapshot', async () => {
    const { listMilestoneSnapshots, readAccrualLink, readPacketByProposal } = await import('../src/core/txn-packet.ts');
    const { Store } = await import('../src/core/store.ts');
    const { books, path, src } = smallBooks();
    books.addAccount({ number: '3100', name: 'Retained Earnings', class: 'E' }, 'alex');
    const proposed = books.propose(rentDraft(src), 'bot');
    const packet = books.packet(proposed.id);
    assert.ok(packet);
    assert.equal(packet.reverseDate, null);
    books.close();

    const store = new Store(path, { now: () => '2026-01-01T00:00:00.000Z' });
    assert.equal(readPacketByProposal(store, proposed.id)?.reverseDate, null);
    assert.equal(readAccrualLink(store, proposed.id), null);
    store.close();

    const opened = Books.open(path);
    postVia(opened, rentDraft(src, 10_000n, '2026-02-01'));
    const close = opened.proposeYearEndClose({ throughDate: '2026-02-28', retainedEarningsAccount: '3100', source: src }, 'alex');
    if (close.proposal !== null) {
      const cref = `proposal:${String(close.proposal.id)}`;
      opened.sign({ subject: cref, role: 'approver', statement: 'close', contentHash: opened.subject(cref).contentHash }, 'alex');
      opened.post(close.proposal.id, 'alex');
    }
    opened.finalizeYearEndClose({ throughDate: '2026-02-28', reason: 'feb', retainedEarningsAccount: '3100' }, 'alex');
    opened.close();
    const after = new Store(path, { now: () => '2026-01-01T00:00:00.000Z' });
    assert.equal(listMilestoneSnapshots(after).length, 1);
    after.close();
  });
});
