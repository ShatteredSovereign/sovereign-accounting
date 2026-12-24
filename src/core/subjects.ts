/**
 * What a sign-off is bound to. A subject is anything a person can approve: a proposed entry
 * (`proposal:7`) or a trial balance as of a date (`tb:2025-12-31`). Its content hash is the
 * sha-256 of its canonical JSON. The sign-off stores that hash; checking a sign-off means
 * recomputing the hash from the books as they are now and comparing.
 *
 * A proposal never changes, so a mismatch there means tampering. A trial balance can change
 * legitimately (someone posts a back-dated entry), and then the sign-off is reported as stale:
 * the person approved numbers that are no longer the numbers.
 */
import { canonicalize, type Json } from './canonical.ts';
import { fail } from './errors.ts';
import { formatMoney } from './money.ts';
import { parseRef } from './refs.ts';
import { trialBalance } from './reports.ts';
import { sha256 } from './hash.ts';
import { str, type Store } from './store.ts';

/** Canonicalized content and SHA-256 hash of a signable subject (proposal or trial balance). */
export interface SubjectContent {
  readonly ref: string;
  readonly kind: 'proposal' | 'tb';
  readonly content: Json;
  readonly contentHash: Buffer;
}

/** Resolves a subject reference to its canonical JSON payload and SHA-256 content hash. */
export function subjectContent(store: Store, ref: string): SubjectContent {
  const r = parseRef(ref);
  if (r.kind === 'proposal') {
    const row = store.get('SELECT payload FROM proposals WHERE id = ?', r.id);
    if (!row) fail('NOT_FOUND', `no ${ref}`);
    const text = str(row.payload);
    return { ref, kind: 'proposal', content: JSON.parse(text) as Json, contentHash: sha256(text) };
  }
  if (r.kind === 'tb') {
    const content = trialBalanceContent(store, r.asOf);
    return { ref, kind: 'tb', content, contentHash: sha256(canonicalize(content)) };
  }
  return fail('NOT_ALLOWED', `${ref} is not something that can be signed (sign a proposal:N or a tb:YYYY-MM-DD)`);
}

function trialBalanceContent(store: Store, asOf: string): Json {
  const tb = trialBalance(store, asOf);
  return {
    asOf,
    rows: tb.rows.map((row) => ({ account: row.account, name: row.name, debit: formatMoney(row.debitCents), credit: formatMoney(row.creditCents) })),
    totalDebit: formatMoney(tb.totalDebitCents),
    totalCredit: formatMoney(tb.totalCreditCents),
  };
}
