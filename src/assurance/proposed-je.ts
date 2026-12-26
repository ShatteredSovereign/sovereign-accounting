/**
 * Proposed vs. Unadopted Journal Entries lifecycle with idempotent GL posting (FM-024).
 */
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Books } from '../core/books.ts';
import { fail } from '../core/errors.ts';
import { assertCents } from '../core/money.ts';
import { isoDate } from '../core/validate.ts';
import {
  MISSTATEMENT_KINDS,
  type MisstatementKind,
  type ProposedJeInput,
  type ProposedJeLine,
  type ProposedJeRecord,
} from './types.ts';
import { assertEngagementYear } from './profiles.ts';

function assertMisstatementKind(raw: string): MisstatementKind {
  if (!(MISSTATEMENT_KINDS as readonly string[]).includes(raw)) {
    fail('INVALID_INPUT', `misstatementKind must be factual, judgmental, or projected (got: ${raw})`);
  }
  return raw as MisstatementKind;
}

function validateOneJeLine(line: ProposedJeLine): ProposedJeLine {
  const account = line.account.trim();
  if (account === '') fail('INVALID_INPUT', 'Proposed JE line account must be non-empty');
  assertCents(line.amountCents, 'line.amountCents');
  if (line.amountCents === 0n) fail('INVALID_INPUT', 'Proposed JE line amountCents must be non-zero');
  return line.memo !== undefined ? { account, amountCents: line.amountCents, memo: line.memo } : { account, amountCents: line.amountCents };
}

/** Validates balanced proposed JE lines in exact integer cents. */
export function validateProposedJeLines(lines: readonly ProposedJeLine[]): readonly ProposedJeLine[] {
  if (lines.length < 2) fail('INVALID_INPUT', 'A proposed journal entry requires at least 2 lines');
  const out = lines.map(validateOneJeLine);
  let sum = 0n;
  for (const line of out) sum += line.amountCents;
  if (sum !== 0n) fail('UNBALANCED', `Proposed JE lines do not balance (net delta: ${sum.toString()} cents)`);
  return out;
}

/** Creates a validated ProposedJeRecord in 'proposed' status. */
export function createProposedJeRecord(input: ProposedJeInput, now = new Date().toISOString()): ProposedJeRecord {
  const id = input.id !== undefined && input.id.trim() !== '' ? input.id.trim() : `pje-${randomUUID().slice(0, 8)}`;
  const engagementYear = assertEngagementYear(input.engagementYear);
  const date = isoDate(input.date, 'date');
  const memo = input.memo.trim();
  const rationale = input.rationale.trim();
  const proposedBy = input.proposedBy.trim();
  if (memo === '' || rationale === '' || proposedBy === '') {
    fail('INVALID_INPUT', 'memo, rationale, and proposedBy must be non-empty');
  }
  const misstatementKind = assertMisstatementKind(input.misstatementKind);
  const priorPeriodCarryoverCents = input.priorPeriodCarryoverCents ?? 0n;
  assertCents(priorPeriodCarryoverCents, 'priorPeriodCarryoverCents');
  const lines = validateProposedJeLines(input.lines);
  return {
    id,
    engagementYear,
    date,
    memo,
    rationale,
    misstatementKind,
    priorPeriodCarryoverCents,
    lines,
    status: 'proposed',
    proposedBy,
    proposedAt: now,
  };
}

function ensureApproverActor(books: Books, handle: string): string {
  const clean = handle.trim();
  if (clean === '') fail('INVALID_INPUT', 'decidedBy must be non-empty');
  const existing = books.actors().find((a) => a.handle === clean);
  if (existing !== undefined) {
    if (existing.kind !== 'human') fail('NOT_ALLOWED', `Approver '${clean}' must be a human actor`);
    return clean;
  }
  books.addActor({ handle: clean, kind: 'human', displayName: clean });
  return clean;
}

function ensureWorkpaperSource(books: Books, record: ProposedJeRecord, actor: string, explicitSource?: string): string {
  if (explicitSource !== undefined && explicitSource.trim() !== '') return explicitSource.trim();
  const existing = books.sources();
  if (existing.length > 0 && existing[0] !== undefined) return existing[0].displayNo;
  const dir = mkdtempSync(join(tmpdir(), 'sa-pje-'));
  try {
    const filePath = join(dir, `proposed-je-${record.id}.txt`);
    writeFileSync(
      filePath,
      `Assurance Proposed JE ${record.id}\nDate: ${record.date}\nMemo: ${record.memo}\nRationale: ${record.rationale}\n`,
      'utf8',
    );
    return books.addSource({ path: filePath, provenance: 'firm' }, actor).displayNo;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * Accepts a proposed JE and posts it to the canonical Books ledger.
 * Strictly idempotent (FM-024): if already accepted_posted, returns the existing record without double-posting.
 */
export function acceptAndPostProposedJe(
  books: Books,
  record: ProposedJeRecord,
  options: { readonly decidedBy: string; readonly note?: string; readonly sourceDisplayNo?: string; readonly now?: string },
): ProposedJeRecord {
  if (record.status === 'accepted_posted' && record.postedEntryNumber !== undefined) {
    return record;
  }
  if (record.status === 'passed_unadopted') {
    fail('INVALID_INPUT', `Proposed JE '${record.id}' was already passed as unadopted`);
  }
  const actor = ensureApproverActor(books, options.decidedBy);
  const sourceNo = ensureWorkpaperSource(books, record, actor, options.sourceDisplayNo);
  const proposal = books.propose(
    {
      date: record.date,
      memo: `[AJE ${record.id}] ${record.memo}`,
      kind: 'adjusting',
      lines: record.lines.map((l) => ({ account: l.account, amountCents: l.amountCents, ...(l.memo !== undefined ? { memo: l.memo } : {}) })),
      cites: [{ source: sourceNo }],
    },
    actor,
  );
  books.sign(
    {
      subject: `proposal:${proposal.id}`,
      role: 'approver',
      contentHash: proposal.contentHash,
      statement: options.note ?? `Approved assurance AJE ${record.id}`,
    },
    actor,
  );
  const posted = books.post(proposal.id, actor);
  return {
    ...record,
    status: 'accepted_posted',
    decidedBy: actor,
    decidedAt: options.now ?? new Date().toISOString(),
    decisionNote: options.note ?? 'Accepted and posted to GL',
    postedProposalId: proposal.id,
    postedEntryNumber: posted.number,
  };
}

/** Marks a proposed JE as passed (unadopted) so it rolls into the AU-C 450 SUM schedule. */
export function passProposedJe(
  record: ProposedJeRecord,
  options: { readonly decidedBy: string; readonly note?: string; readonly now?: string },
): ProposedJeRecord {
  if (record.status === 'accepted_posted') {
    fail('INVALID_INPUT', `Proposed JE '${record.id}' is already posted as JE-${String(record.postedEntryNumber ?? 0)} and cannot be passed`);
  }
  const decidedBy = options.decidedBy.trim();
  if (decidedBy === '') fail('INVALID_INPUT', 'decidedBy must be non-empty');
  return {
    ...record,
    status: 'passed_unadopted',
    decidedBy,
    decidedAt: options.now ?? new Date().toISOString(),
    decisionNote: options.note ?? 'Passed by management; rolled into AU-C 450 SUM',
  };
}
