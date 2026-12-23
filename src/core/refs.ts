/**
 * Stable references to things in the books: `je:12`, `proposal:7`, `acct:1000`, `src:S-0003`,
 * `sig:4`, `tb:2025-12-31`. Later phases turn these into links in every output, so the format is
 * part of the public contract and is kept deliberately small and strict.
 */
import { fail } from './errors.ts';
import { accountNumber, isoDate } from './validate.ts';

/** A parsed reference to something in the books, tagged by kind. See parseRef for the text forms. */
export type Ref =
  | { readonly kind: 'je'; readonly number: number }
  | { readonly kind: 'proposal'; readonly id: number }
  | { readonly kind: 'sig'; readonly id: number }
  | { readonly kind: 'acct'; readonly number: string }
  | { readonly kind: 'src'; readonly displayNo: string }
  | { readonly kind: 'tb'; readonly asOf: string };

const ID = /^[1-9][0-9]{0,15}$/;

/** Parse a reference such as je:12, proposal:7, sig:4, acct:1000, src:S-0003 or tb:2025-12-31. Throws SaError INVALID_INPUT for anything else. */
export function parseRef(text: string): Ref {
  const i = text.indexOf(':');
  if (i < 0) fail('INVALID_INPUT', `not a reference: ${JSON.stringify(text)} (expected something like je:12 or proposal:3)`);
  const kind = text.slice(0, i);
  const rest = text.slice(i + 1);
  switch (kind) {
    case 'je':
      return { kind, number: idPart(rest, text) };
    case 'proposal':
    case 'sig':
      return { kind, id: idPart(rest, text) };
    case 'acct':
      return { kind, number: accountNumber(rest) };
    case 'src':
      if (!/^S-[0-9]{4,9}$/.test(rest)) fail('INVALID_INPUT', `not a source reference: ${text}`);
      return { kind, displayNo: rest };
    case 'tb':
      return { kind, asOf: isoDate(rest, 'trial balance date') };
    default:
      return fail('INVALID_INPUT', `unknown reference kind "${kind}" in ${JSON.stringify(text)}`);
  }
}

function idPart(rest: string, whole: string): number {
  if (!ID.test(rest)) fail('INVALID_INPUT', `not a valid id in ${JSON.stringify(whole)}`);
  return Number(rest);
}

/** Format a parsed reference back to its text form; parseRef(formatRef(r)) gives back r. */
export function formatRef(ref: Ref): string {
  switch (ref.kind) {
    case 'je':
      return `je:${ref.number}`;
    case 'proposal':
    case 'sig':
      return `${ref.kind}:${ref.id}`;
    case 'acct':
      return `acct:${ref.number}`;
    case 'src':
      return `src:${ref.displayNo}`;
    case 'tb':
      return `tb:${ref.asOf}`;
  }
}

/** Format a journal entry number for display, e.g. 12 becomes JE-0012. */
export function formatEntryNo(n: number): string {
  return `JE-${String(n).padStart(4, '0')}`;
}

/** Format a source document number for display, e.g. 3 becomes S-0003. */
export function formatSourceNo(n: number): string {
  return `S-${String(n).padStart(4, '0')}`;
}
