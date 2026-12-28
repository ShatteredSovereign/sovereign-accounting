/**
 * Human sign-off and posting for Books. Kept beside the ledger class so books.ts
 * stays within the repository file-size ratchet.
 */
import type { KeyObject } from 'node:crypto';
import type { Json } from './canonical.ts';
import { checkReversalTarget, signatureFor } from './books-draft.ts';
import { assertProposalReadyToPost, proposalIsSuperseded, readHead, subjectContent, type Actor, type PostedEntry, type Proposal, type Signoff } from './books-queries.ts';
import { assertBooksPeriodAllows } from './books-lock.ts';
import { fail } from './errors.ts';
import { HASH_SHA256, SIG_ED25519, SIG_NONE, SIGNOFF_FORMAT, toHex } from './hash.ts';
import { nextId, type EventType, type PostedPayload, type SignoffPayload, type SignRole } from './events.ts';
import { num, type Store } from './store.ts';
import * as v from './validate.ts';
import { stagePostedReversal, type BooksCloseSurface } from './books-propose.ts';

/** Host surface used by sign and post. */
export interface SignPostHost {
  readonly store: Store;
  actor(handle: string): Actor;
  proposal(id: number): Proposal;
  record(actorId: number, type: EventType, ref: string, payload: Json): void;
  verifiedSubject(subject: string, expectedHash: string): ReturnType<typeof subjectContent>;
  closeSurface(): BooksCloseSurface;
}

/** Record a human sign-off bound to the content hash the person was shown. */
export function signOnBooks(
  host: SignPostHost,
  input: { subject: string; role: SignRole; statement: string; contentHash: string; privateKey?: KeyObject | string },
  by: string,
): Signoff {
  if (!['preparer', 'reviewer', 'approver'].includes(input.role)) fail('INVALID_INPUT', 'role must be preparer, reviewer or approver');
  const statement = v.text(input.statement, 'statement', 1000);
  const actor = host.actor(by);
  if (actor.kind !== 'human') fail('NOT_ALLOWED', `${actor.handle} is registered as ${actor.kind}, not human; only humans sign`);
  const s = host.verifiedSubject(input.subject, input.contentHash.toLowerCase());
  const dup = host.store.get('SELECT id FROM signoffs WHERE subject_ref = ? AND content_hash = ? AND role = ? AND actor_id = ?', s.ref, s.contentHash, input.role, actor.id);
  if (dup) fail('DUPLICATE', `${actor.handle} already signed ${s.ref} as ${input.role} (sig:${num(dup.id)})`);
  const head = readHead(host.store).hash;
  const ids = { signoffVer: SIGNOFF_FORMAT, hashAlg: HASH_SHA256, sigAlg: actor.hasKey ? SIG_ED25519 : SIG_NONE };
  const signature = signatureFor({ store: host.store, actor, key: input.privateKey, ids, contentHash: s.contentHash, head });
  const p: SignoffPayload = {
    id: nextId(host.store, 'signoffs'), subjectRef: s.ref, contentHash: toHex(s.contentHash), role: input.role,
    actorId: actor.id, statement, headHash: toHex(head), signature, ...ids,
  };
  host.record(actor.id, 'signoff.added', `sig:${p.id}`, p);
  return { id: p.id, subject: s.ref, role: input.role, signer: actor.handle, contentHash: p.contentHash, headHash: p.headHash, signed: signature !== null };
}

function approverSignoffId(store: Store, proposalId: number): number {
  const sig = store.get(
    `SELECT s.id FROM signoffs s JOIN actors a ON a.id = s.actor_id JOIN proposals p ON p.id = ?1
     WHERE s.subject_ref = ?2 AND s.role = 'approver' AND a.kind = 'human' AND s.content_hash = p.payload_sha ORDER BY s.id DESC LIMIT 1`,
    proposalId, `proposal:${proposalId}`,
  );
  if (!sig) fail('NOT_ALLOWED', `proposal:${proposalId} has no human approver sign-off; sign it first`);
  return num(sig.id);
}

/** Post an approved proposal and stage any auto-reversal. */
export function postOnBooks(host: SignPostHost, proposalId: number, by: string): PostedEntry {
  const actor = host.actor(by);
  if (actor.kind !== 'human') fail('NOT_ALLOWED', `${actor.handle} is registered as ${actor.kind}, not human; only humans post entries`);
  const prop = host.proposal(proposalId);
  assertProposalReadyToPost(prop, proposalIsSuperseded(host.store, proposalId));
  const signoffId = approverSignoffId(host.store, proposalId);
  checkReversalTarget(host.store, prop.entry);
  assertBooksPeriodAllows(host.store, prop.entry.date, prop.entry.kind);
  const id = nextId(host.store, 'entries');
  const p: PostedPayload = { id, number: id, proposalId, signoffId, postedBy: actor.id };
  host.record(actor.id, 'entry.posted', `je:${id}`, p);
  stagePostedReversal(host.closeSurface(), proposalId, by);
  const total = prop.entry.lines.reduce((t, l) => (BigInt(l.amountCents) > 0n ? t + BigInt(l.amountCents) : t), 0n);
  return { number: id, proposalId, date: prop.entry.date, kind: prop.entry.kind, memo: prop.entry.memo, totalCents: total };
}
