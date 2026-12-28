/**
 * Reads the entry JSON a person or an agent writes for `sa propose`. Amounts are decimal strings
 * under "debit" or "credit". JSON numbers are refused on purpose: JSON.parse turns 0.1 into a
 * binary float and 12345678901234567 into a different number before we could check it.
 */
import type { EntryDraft } from '../core/books.ts';
import { fail } from '../core/errors.ts';
import { parseMoney } from '../core/money.ts';

const ENTRY_KEYS = new Set(['date', 'memo', 'kind', 'reversesEntry', 'lines', 'cites', 'autoReverse', 'reverseDate', 'confirmBackdate', 'missingSupport']);
const LINE_KEYS = new Set(['account', 'debit', 'credit', 'memo']);
const CITE_KEYS = new Set(['source', 'page', 'line', 'quote']);

function record(value: unknown, label: string, allowed: ReadonlySet<string>): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) fail('INVALID_INPUT', `${label} must be a JSON object`);
  const r = value as Record<string, unknown>;
  for (const k of Object.keys(r)) if (!allowed.has(k)) fail('INVALID_INPUT', `${label} has an unknown field "${k}"`);
  return r;
}

function lineAmount(l: Record<string, unknown>, label: string): bigint {
  const hasDebit = l.debit !== undefined;
  const hasCredit = l.credit !== undefined;
  if (hasDebit === hasCredit) fail('INVALID_INPUT', `${label} needs exactly one of "debit" or "credit"`);
  const raw = hasDebit ? l.debit : l.credit;
  if (typeof raw !== 'string') fail('INVALID_INPUT', `${label}: write amounts as text, e.g. "125.00", not as a JSON number`);
  const cents = parseMoney(raw);
  if (cents <= 0n) fail('INVALID_INPUT', `${label}: amounts must be positive; use "credit" instead of a negative debit`);
  return hasDebit ? cents : -cents;
}

function parseLine(raw: unknown, index: number): EntryDraft['lines'][number] {
  const label = `line ${String(index + 1)}`;
  const l = record(raw, label, LINE_KEYS);
  return {
    account: l.account as string,
    amountCents: lineAmount(l, label),
    ...(l.memo === undefined ? {} : { memo: l.memo as string }),
  };
}

function parseCite(raw: unknown, index: number): EntryDraft['cites'][number] {
  const c = record(raw, `citation ${String(index + 1)}`, CITE_KEYS);
  return {
    source: c.source as string,
    ...(c.page === undefined ? {} : { page: c.page as number }),
    ...(c.line === undefined ? {} : { line: c.line as number }),
    ...(c.quote === undefined ? {} : { quote: c.quote as string }),
  };
}

function parseRawJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch (err) {
    fail('INVALID_INPUT', `entry file is not valid JSON: ${(err as Error).message}`);
  }
}

function optionalDraftFlags(e: Record<string, unknown>): Partial<EntryDraft> {
  return {
    ...(e.kind === undefined ? {} : { kind: e.kind as EntryDraft['kind'] & string }),
    ...(e.reversesEntry === undefined ? {} : { reversesEntry: e.reversesEntry as number }),
    ...(e.autoReverse === undefined ? {} : { autoReverse: e.autoReverse as boolean }),
    ...(e.reverseDate === undefined ? {} : { reverseDate: e.reverseDate as string }),
    ...(e.confirmBackdate === undefined ? {} : { confirmBackdate: e.confirmBackdate as boolean }),
    ...(e.missingSupport === undefined ? {} : { missingSupport: e.missingSupport as boolean }),
  };
}

/** Parses and validates a JSON journal entry draft supplied to `sa propose`. */
export function parseEntryJson(text: string): EntryDraft {
  const e = record(parseRawJson(text), 'entry', ENTRY_KEYS);
  if (!Array.isArray(e.lines)) fail('INVALID_INPUT', 'entry needs a "lines" list');
  if (!Array.isArray(e.cites)) fail('INVALID_INPUT', 'entry needs a "cites" list');
  return {
    date: e.date as string,
    memo: e.memo as string,
    lines: (e.lines as unknown[]).map(parseLine),
    cites: (e.cites as unknown[]).map(parseCite),
    ...optionalDraftFlags(e),
  };
}
