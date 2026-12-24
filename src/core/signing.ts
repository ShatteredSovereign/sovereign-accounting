/**
 * Optional ed25519 signatures on sign-offs. A person who registers a public key must sign with the
 * matching private key; the signature covers the content hash and the chain head at signing time.
 * The private key never enters the books. This is what stops an agent with access to the books file
 * (but not the person's key) from producing a sign-off that verifies.
 */
import { createPrivateKey, createPublicKey, sign as cryptoSign, verify as cryptoVerify, type KeyObject } from 'node:crypto';
import { SIG_ED25519 } from './hash.ts';
import { fail } from './errors.ts';

const SPKI_PREFIX = Buffer.from('302a300506032b6570032100', 'hex');

/** Extracts the raw 32-byte Ed25519 public key from a PEM or KeyObject. */
export function rawPublicKey(key: KeyObject | string): Buffer {
  const k = typeof key === 'string' ? createPublicKey(key) : key;
  if (k.asymmetricKeyType !== 'ed25519') fail('INVALID_INPUT', 'public key must be ed25519');
  const der = k.type === 'private' ? createPublicKey(k).export({ format: 'der', type: 'spki' }) : k.export({ format: 'der', type: 'spki' });
  return Buffer.from(der.subarray(SPKI_PREFIX.length));
}

function publicKeyFromRaw(raw: Uint8Array): KeyObject {
  return createPublicKey({ key: Buffer.concat([SPKI_PREFIX, raw]), format: 'der', type: 'spki' });
}

/**
 * The bytes a key signs. The format version and both algorithm identifiers are in them, so a
 * signature cannot be replayed as if it had been made under a different format or algorithm.
 * Each text field ends in a newline and none may contain one, so the encoding is unambiguous.
 */
export function signoffMessage(ids: SignoffIds, contentHash: Uint8Array, headHash: Uint8Array): Buffer {
  return Buffer.concat([Buffer.from(`sovereign-accounting/signoff/v${ids.signoffVer}/${ids.hashAlg}/${ids.sigAlg}\n`), contentHash, headHash]);
}

/** Version and algorithm identifiers bound into every sign-off signature. */
export interface SignoffIds {
  readonly signoffVer: number;
  readonly hashAlg: string;
  readonly sigAlg: string;
}

/** Signs a canonical sign-off message with an Ed25519 private key. */
export function signSignoff(privateKey: KeyObject | string, ids: SignoffIds, contentHash: Uint8Array, headHash: Uint8Array): Buffer {
  const k = typeof privateKey === 'string' ? createPrivateKey(privateKey) : privateKey;
  if (k.type !== 'private' || k.asymmetricKeyType !== 'ed25519') fail('INVALID_INPUT', 'signing key must be an ed25519 private key');
  return cryptoSign(null, signoffMessage(ids, contentHash, headHash), k);
}

/** Input payload for verifying an Ed25519 sign-off signature. */
export interface VerifySignoffInput {
  readonly rawPub: Uint8Array;
  readonly ids: SignoffIds;
  readonly contentHash: Uint8Array;
  readonly headHash: Uint8Array;
  readonly signature: Uint8Array;
}

/** Verifies an Ed25519 sign-off signature against the canonical sign-off message. */
export function verifySignoff(input: VerifySignoffInput): boolean {
  try {
    if (input.ids.sigAlg !== SIG_ED25519) return false;
    return cryptoVerify(null, signoffMessage(input.ids, input.contentHash, input.headHash), publicKeyFromRaw(input.rawPub), input.signature);
  } catch {
    return false;
  }
}
