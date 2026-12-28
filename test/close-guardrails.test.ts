import { strict as assert } from 'node:assert';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { main, type Io } from '../src/cli/main.ts';
import {
  Books,
  evaluateDateGuardrails,
  firstDayOfNextPeriod,
  parseAjeV1Payload,
  planYearEndClose,
  serializeRedactedPacket,
} from '../src/core/index.ts';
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

function closeBooks(): { books: Books; dir: string; path: string; src: string } {
  const ctx = smallBooks();
  ctx.books.addAccount({ number: '3100', name: 'Retained Earnings', class: 'E' }, 'alex');
  ctx.books.addAccount({ number: '2000', name: 'Accrued Expenses', class: 'L' }, 'alex');
  return ctx;
}

describe('date guardrails and first-of-next-period', () => {
  it('flags cross-year backdates, wrong-year futures, and defaults reverse dates to the next month', () => {
    const late = evaluateDateGuardrails({ effectiveDate: '2025-12-31', recordedAt: '2026-04-15T12:00:00Z' });
    assert.equal(late.needsConfirmation, true);
    assert.ok(late.warnings.some((w) => w.code === 'CROSS_YEAR_BACKDATE'));
    const typo = evaluateDateGuardrails({ effectiveDate: '2027-01-03', recordedAt: '2026-01-03T00:00:00Z' });
    assert.ok(typo.warnings.some((w) => w.code === 'WRONG_YEAR'));
    assert.equal(firstDayOfNextPeriod('2025-12-31'), '2026-01-01');
    assert.equal(firstDayOfNextPeriod('2026-06-30'), '2026-07-01');
  });
});

describe('flexible year-end close', () => {
  it('closes an arbitrary fiscal date, zeros P&L into retained earnings, snapshots, and locks', () => {
    const { books, src } = closeBooks();
    postVia(books, {
      date: '2026-06-15',
      memo: 'June sale',
      lines: [{ account: '1000', amountCents: 80_000n }, { account: '4000', amountCents: -80_000n }],
      cites: [{ source: src, line: 3, quote: 'Customer deposit' }],
    });
    postVia(books, rentDraft(src, 30_000n, '2026-06-20'));
    const plan = books.planYearEndClose({ throughDate: '2026-06-30', retainedEarningsAccount: '3100' });
    assert.equal(plan.netIncomeCents, 50_000n);
    assert.equal(plan.lines.reduce((s, l) => s + l.amountCents, 0n), 0n);
    const proposed = books.proposeYearEndClose({ throughDate: '2026-06-30', retainedEarningsAccount: '3100', source: src }, 'alex');
    assert.ok(proposed.proposal);
    const closeRef = `proposal:${String(proposed.proposal.id)}`;
    books.sign({ subject: closeRef, role: 'approver', statement: 'close', contentHash: books.subject(closeRef).contentHash }, 'alex');
    books.post(proposed.proposal.id, 'alex');
    const done = books.finalizeYearEndClose({
      throughDate: '2026-06-30',
      reason: 'FY close June 30',
      retainedEarningsAccount: '3100',
      closingProposalId: proposed.proposal.id,
    }, 'alex');
    assert.equal(done.closedThrough, '2026-06-30');
    assert.match(done.snapshotId, /^MS-/);
    assert.equal(done.netIncomeCents, '50000');
    const tb = books.trialBalance({ asOf: '2026-06-30' });
    assert.equal(tb.rows.filter((r) => r.class === 'R' || r.class === 'X').every((r) => r.balanceCents === 0n), true);
    books.close();
  });

  it('refuses agent year-end close and refuses finalize while P&L is still open', () => {
    const { books, src } = closeBooks();
    postVia(books, rentDraft(src, 10_000n, '2026-03-01'));
    assert.throws(() => books.proposeYearEndClose({ throughDate: '2026-03-31', source: src }, 'bot'), /only humans/);
    assert.throws(
      () => books.finalizeYearEndClose({ throughDate: '2026-03-31', reason: 'too early', retainedEarningsAccount: '3100' }, 'alex'),
      /not zero/,
    );
    books.close();
  });
});

describe('auto-reversing accruals and packets', () => {
  it('stages a balanced reversing proposal linked to the original packet', () => {
    const { books, src } = closeBooks();
    const n = postVia(books, {
      date: '2025-12-31',
      memo: 'Accrue December utilities',
      kind: 'adjusting',
      autoReverse: true,
      lines: [{ account: '6100', amountCents: 12_000n }, { account: '2000', amountCents: -12_000n }],
      cites: [{ source: src, line: 2, quote: 'Rent January' }],
    });
    const posted = books.proposals('posted').find((p) => p.postedAs === n);
    assert.ok(posted);
    const packet = books.packet(posted.id);
    assert.ok(packet);
    assert.equal(packet.autoReverse, true);
    assert.equal(packet.reverseDate, '2026-01-01');
    const reversal = books.proposals('open').find((p) => p.entry.reversesEntry === n);
    assert.ok(reversal);
    assert.equal(reversal.entry.date, '2026-01-01');
    assert.equal(reversal.entry.lines.reduce((s, l) => s + BigInt(l.amountCents), 0n), 0n);
    books.close();
  });

  it('binds every proposal to an immutable txn_packet_id and tags missing support', () => {
    const { books, src } = closeBooks();
    const cited = books.propose(rentDraft(src), 'bot');
    assert.match(cited.packetId ?? '', /^PKT-/);
    const packet = books.packet(cited.id);
    assert.equal(packet?.packetId, cited.packetId);
    assert.equal(packet?.envelope.effective_date, '2025-01-03');
    assert.equal(packet?.envelope.actor_id, 'bot');
    const unsupported = books.propose({
      date: '2026-01-02',
      memo: 'Estimate with no document yet',
      missingSupport: true,
      lines: [{ account: '6100', amountCents: 1_000n }, { account: '1000', amountCents: -1_000n }],
      cites: [],
    }, 'bot');
    assert.equal(books.packet(unsupported.id)?.missingSupport, true);
    books.close();
  });
});

describe('strict date confirmation and close exceptions', () => {
  it('refuses unconfirmed cross-year backdates in strict mode and reports post-close drift', () => {
    const dir = tempDir();
    const path = join(dir, 'books.sqlite');
    const books = Books.create(path, { name: 'Strict Co' }, {
      clock: () => '2026-04-15T12:00:00.000Z',
      closeGuardrails: { strict: true },
    });
    books.addActor({ handle: 'alex', kind: 'human', displayName: 'Alex' });
    books.addActor({ handle: 'bot', kind: 'agent', displayName: 'Bot' });
    books.addAccount({ number: '1000', name: 'Cash', class: 'A' }, 'alex');
    books.addAccount({ number: '4000', name: 'Sales', class: 'R' }, 'alex');
    books.addAccount({ number: '6100', name: 'Rent', class: 'X' }, 'alex');
    books.addAccount({ number: '3100', name: 'Retained Earnings', class: 'E' }, 'alex');
    const file = join(dir, 'statement.csv');
    writeFileSync(file, 'date,description,amount\n2025-12-31,Year end accrual,-100.00\n');
    const src = books.addSource({ path: file }, 'alex').displayNo;
    assert.throws(
      () => books.propose({
        date: '2025-12-31',
        memo: 'Late December accrual',
        lines: [{ account: '6100', amountCents: 10_000n }, { account: '1000', amountCents: -10_000n }],
        cites: [{ source: src }],
      }, 'bot'),
      /explicit confirmation/,
    );
    const confirmed = books.propose({
      date: '2025-12-31',
      memo: 'Late December accrual',
      confirmBackdate: true,
      lines: [{ account: '6100', amountCents: 10_000n }, { account: '1000', amountCents: -10_000n }],
      cites: [{ source: src }],
    }, 'bot');
    const ref = `proposal:${String(confirmed.id)}`;
    books.sign({ subject: ref, role: 'approver', statement: 'ok', contentHash: books.subject(ref).contentHash }, 'alex');
    books.post(confirmed.id, 'alex');
    const close = books.proposeYearEndClose({ throughDate: '2025-12-31', retainedEarningsAccount: '3100', source: src }, 'alex');
    if (close.proposal !== null) {
      const cref = `proposal:${String(close.proposal.id)}`;
      books.sign({ subject: cref, role: 'approver', statement: 'close', contentHash: books.subject(cref).contentHash }, 'alex');
      books.post(close.proposal.id, 'alex');
    }
    books.finalizeYearEndClose({ throughDate: '2025-12-31', reason: 'filed', retainedEarningsAccount: '3100' }, 'alex');
    const drift = books.propose({
      date: '2025-12-31',
      memo: 'Post-filing drift',
      kind: 'adjusting',
      confirmBackdate: true,
      lines: [{ account: '6100', amountCents: 2_000n }, { account: '1000', amountCents: -2_000n }],
      cites: [{ source: src }],
    }, 'bot');
    const dref = `proposal:${String(drift.id)}`;
    books.sign({ subject: dref, role: 'approver', statement: 'drift', contentHash: books.subject(dref).contentHash }, 'alex');
    books.post(drift.id, 'alex');
    const report = books.closeExceptions();
    assert.ok(report.lateBackdatedEntries.some((e) => e.effectiveDate === '2025-12-31'));
    assert.ok(report.postFilingDrift.some((e) => e.memo === 'Post-filing drift'));
    assert.ok(report.softCloseOverrides.length >= 1);
    books.close();
  });
});

describe('AJE v1 import and PII redaction', () => {
  it('imports a balanced AJE payload and strips SSNs, EINs, secrets and out-of-ACL clients', () => {
    const { books, src } = closeBooks();
    const payload = parseAjeV1Payload({
      schemaVersion: 'sovereign.accounting.aje.v1',
      clientId: 'client-a',
      engagementId: 'eng-1',
      approvedBy: 'cpa',
      ajes: [{
        id: 'AJE-1',
        date: '2026-01-31',
        memo: 'CPA utilities accrual',
        lines: [
          { account: '6100', amountCents: '4500' },
          { account: '2000', amountCents: '-4500' },
        ],
        cites: [{ source: src }],
      }],
    });
    const imported = books.importAjeV1(payload, 'bot', src);
    assert.equal(imported.length, 1);
    assert.equal(books.packet(imported[0]!.id)?.originModule, 'sovereign-workpapers');
    const redacted = serializeRedactedPacket({
      client_id: 'client-b',
      memo: 'SSN 123-45-6789 EIN 12-3456789 acct 123456789012', // data-guard: allow
      api_key: 'super-secret',
      nested: { email: 'pat@examplecorp.test' },
    }, { allowedClientIds: ['client-a'] });
    assert.deepEqual(redacted, { redacted: true, reason: 'out-of-acl' });
    const kept = serializeRedactedPacket({
      client_id: 'client-a',
      memo: 'SSN 123-45-6789 EIN 12-3456789', // data-guard: allow
      api_key: 'super-secret',
    }, { allowedClientIds: ['client-a'] }) as { memo: string; api_key: string };
    assert.match(kept.memo, /redacted-ssn/);
    assert.match(kept.memo, /redacted-ein/);
    assert.equal(kept.api_key, '[redacted]');
    books.close();
  });
});

describe('close CLI', () => {
  it('runs close-year, close-exceptions, and refuses a missing through date', async () => {
    const { books, path, src } = closeBooks();
    postVia(books, rentDraft(src, 20_000n, '2026-02-01'));
    books.close();
    const missing = await sa(['close-year', '--books', path, '--as', 'alex', '--reason', 'x']);
    assert.equal(missing.code, 2);
    const first = await sa(['close-year', '--books', path, '--through', '2026-02-28', '--as', 'alex', '--reason', 'Feb close', '--source', src, '--re-account', '3100']);
    assert.equal(first.code, 0, first.err);
    assert.match(first.out, /Proposed closing entry/);
    const opened = Books.open(path);
    const proposal = opened.proposals('open').find((p) => p.entry.memo.startsWith('Year-end close'));
    assert.ok(proposal);
    const ref = `proposal:${String(proposal.id)}`;
    opened.sign({ subject: ref, role: 'approver', statement: 'close', contentHash: opened.subject(ref).contentHash }, 'alex');
    opened.post(proposal.id, 'alex');
    opened.close();
    const second = await sa(['close-year', '--books', path, '--through', '2026-02-28', '--as', 'alex', '--reason', 'Feb close', '--re-account', '3100', '--json']);
    assert.equal(second.code, 0, second.err);
    const exceptions = await sa(['close-exceptions', '--books', path, '--json']);
    assert.equal(exceptions.code, 0, exceptions.err);
    const parsed = JSON.parse(exceptions.out) as { closedThrough: string | null };
    assert.equal(parsed.closedThrough, '2026-02-28');
  });
});

describe('pure close planner', () => {
  it('plans a balanced close from a trial balance and rejects a missing retained-earnings account', () => {
    const plan = planYearEndClose({
      throughDate: '2026-09-30',
      retainedEarningsAccount: '3100',
      trialBalance: {
        asOf: '2026-09-30',
        balanced: true,
        totalDebitCents: 100n,
        totalCreditCents: 100n,
        rows: [
          { account: '4000', name: 'Sales', class: 'R', normal: 'C', balanceCents: -100n, debitCents: 0n, creditCents: 100n },
          { account: '1000', name: 'Cash', class: 'A', normal: 'D', balanceCents: 100n, debitCents: 100n, creditCents: 0n },
        ],
      },
    });
    assert.equal(plan.netIncomeCents, 100n);
    assert.equal(plan.lines.reduce((s, l) => s + l.amountCents, 0n), 0n);
  });
});
