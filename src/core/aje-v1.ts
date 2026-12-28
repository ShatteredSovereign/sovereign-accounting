/**
 * CPA-approved AJE payloads (`sovereign.accounting.aje.v1`) from sovereign-workpapers.
 * Amounts travel as integer-cent strings. Every AJE must balance to the cent.
 */
import { fail } from './errors.ts';
import { isoDate } from './validate.ts';

/** Format tag for workpaper AJE imports. */
export const AJE_V1_SCHEMA = 'sovereign.accounting.aje.v1';

/** One balanced adjusting line. `amountCents` is a signed integer-cent string. */
export interface AjeV1Line {
  readonly account: string;
  readonly amountCents: string;
  readonly memo?: string;
}

/** One CPA-approved adjusting journal entry. */
export interface AjeV1Entry {
  readonly id: string;
  readonly date: string;
  readonly memo: string;
  readonly lines: readonly AjeV1Line[];
  readonly cites: readonly { readonly source: string; readonly page?: number; readonly line?: number; readonly quote?: string }[];
}

/** Canonical AJE v1 payload accepted from sovereign-workpapers. */
export interface AjeV1Payload {
  readonly schemaVersion: typeof AJE_V1_SCHEMA;
  readonly clientId: string | null;
  readonly engagementId: string | null;
  readonly approvedBy: string | null;
  readonly ajes: readonly AjeV1Entry[];
}

function asRecord(value: unknown, label: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    fail('INVALID_INPUT', `${label} must be a JSON object`);
  }
  return value as Record<string, unknown>;
}

function asText(value: unknown, label: string): string {
  if (typeof value !== 'string' || value.trim() === '') fail('INVALID_INPUT', `${label} must be non-empty text`);
  return value.trim();
}

function parseCents(raw: unknown, label: string): string {
  if (typeof raw !== 'string' || !/^-?(0|[1-9][0-9]*)$/.test(raw)) {
    fail('INVALID_INPUT', `${label} must be an integer-cent string`);
  }
  if (raw === '0' || raw === '-0') fail('INVALID_INPUT', `${label} must be non-zero`);
  return raw;
}

function parseLine(raw: unknown, index: number): AjeV1Line {
  const line = asRecord(raw, `line ${String(index + 1)}`);
  const memo = line.memo;
  return {
    account: asText(line.account, `line ${String(index + 1)} account`),
    amountCents: parseCents(line.amountCents, `line ${String(index + 1)} amountCents`),
    ...(typeof memo === 'string' && memo.trim() !== '' ? { memo: memo.trim() } : {}),
  };
}

function parseCite(raw: unknown, index: number): AjeV1Entry['cites'][number] {
  const cite = asRecord(raw, `citation ${String(index + 1)}`);
  return {
    source: asText(cite.source, `citation ${String(index + 1)} source`),
    ...(typeof cite.page === 'number' ? { page: cite.page } : {}),
    ...(typeof cite.line === 'number' ? { line: cite.line } : {}),
    ...(typeof cite.quote === 'string' ? { quote: cite.quote } : {}),
  };
}

function parseAje(raw: unknown, index: number): AjeV1Entry {
  const aje = asRecord(raw, `aje ${String(index + 1)}`);
  if (!Array.isArray(aje.lines) || aje.lines.length < 2) {
    fail('INVALID_INPUT', `aje ${String(index + 1)} needs at least two lines`);
  }
  const lines = aje.lines.map(parseLine);
  const net = lines.reduce((sum, line) => sum + BigInt(line.amountCents), 0n);
  if (net !== 0n) fail('UNBALANCED', `aje ${String(index + 1)} does not balance to the cent`);
  const cites = Array.isArray(aje.cites) ? aje.cites.map(parseCite) : [];
  return {
    id: asText(aje.id, `aje ${String(index + 1)} id`),
    date: isoDate(asText(aje.date, `aje ${String(index + 1)} date`), 'aje date'),
    memo: asText(aje.memo, `aje ${String(index + 1)} memo`),
    lines,
    cites,
  };
}

/** Parse and validate a sovereign.accounting.aje.v1 payload. */
export function parseAjeV1Payload(raw: unknown): AjeV1Payload {
  const body = asRecord(raw, 'AJE payload');
  if (body.schemaVersion !== AJE_V1_SCHEMA) {
    fail('INVALID_INPUT', `schemaVersion must be ${AJE_V1_SCHEMA}`);
  }
  if (!Array.isArray(body.ajes) || body.ajes.length === 0) {
    fail('INVALID_INPUT', 'AJE payload needs a non-empty ajes list');
  }
  return {
    schemaVersion: AJE_V1_SCHEMA,
    clientId: typeof body.clientId === 'string' && body.clientId.trim() !== '' ? body.clientId.trim() : null,
    engagementId: typeof body.engagementId === 'string' && body.engagementId.trim() !== '' ? body.engagementId.trim() : null,
    approvedBy: typeof body.approvedBy === 'string' && body.approvedBy.trim() !== '' ? body.approvedBy.trim() : null,
    ajes: body.ajes.map(parseAje),
  };
}
