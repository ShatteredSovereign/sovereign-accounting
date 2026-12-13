/**
 * Public API of the sovereign-accounting core. Zero runtime dependencies: Node 24's built-in
 * node:sqlite and node:crypto only. Everything not exported here is internal and may change.
 */
export { Books } from './books.ts';
export type { Account, Actor, BooksOptions, EntryDraft, Extraction, PostedEntry, Proposal, Signoff, SourceDoc } from './books.ts';
export type { AccountClass, ActorKind, EntryContent, EntryKind, NormalSide, Provenance, SignRole } from './events.ts';
export { SaError, type ErrorCode } from './errors.ts';
export { formatMoney, MAX_ABS_CENTS, parseMoney } from './money.ts';
export { canonicalize, type Json } from './canonical.ts';
export { formatEntryNo, formatRef, formatSourceNo, parseRef, type Ref } from './refs.ts';
export type { LedgerAccount, LedgerLine, LedgerQuery, TrialBalance, TrialBalanceRow } from './reports.ts';
export type { Problem, VerifyReport } from './verify.ts';
