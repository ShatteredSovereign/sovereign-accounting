/**
 * Algorithm identifiers, recorded on every journal row and every sign-off.
 *
 * Algorithms are identified per record so they can be upgraded later, e.g. to post-quantum
 * signatures or a stronger hash, without rewriting old records: a future version adds a new
 * identifier and keeps verifying the old ones under the algorithm they name. Until then, every
 * identifier this version does not know is refused, never assumed to be the current one.
 */

export const CHAIN_FORMAT = 1;
export const HASH_SHA256 = 'sha256';
export const SIGNOFF_FORMAT = 1;
export const SIG_NONE = 'none';
export const SIG_ED25519 = 'ed25519';
/** Format of an extraction record (P1): which source bytes were read, by which extractor, with what checks. */
export const EXTRACTION_FORMAT = 1;

/** Hash algorithms this version can verify. */
export const KNOWN_HASH_ALGS: ReadonlySet<string> = new Set([HASH_SHA256]);
/** Signature algorithms this version can verify. 'none' means the sign-off carries no signature. */
export const KNOWN_SIG_ALGS: ReadonlySet<string> = new Set([SIG_NONE, SIG_ED25519]);
