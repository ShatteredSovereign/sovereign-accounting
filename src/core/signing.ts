/**
 * Optional ed25519 signatures on sign-offs. A person who registers a public key must sign with the
 * matching private key; the signature covers the content hash and the chain head at signing time.
 * The private key never enters the books. This is what stops an agent with access to the books file
 * (but not the person's key) from producing a sign-off that verifies.
 */
import { createPrivateKey, createPublicKey, sign as cryptoSign, verify as cryptoVerify, type KeyObject } from 'node:crypto';
import { fail } from './errors.ts';

const SPKI_PREFIX = Buffer.from('302a300506032b6570032100', 'hex');

export function rawPublicKey(key: KeyObject | string): Buffer {
  const k = typeof key === 'string' ? createPublicKey(key) : key;
  if (k.asymmetricKeyType !== 'ed25519') fail('INVALID_INPUT', 'public key must be ed25519');
  const der = k.type === 'private' ? createPublicKey(k).export({ format: 'der', type: 'spki' }) : k.export({ format: 'der', type: 'spki' });
  return Buffer.from(der.subarray(SPKI_PREFIX.length));
}

function publicKeyFromRaw(raw: Uint8Array): KeyObject {
  return createPublicKey({ key: Buffer.concat([SPKI_PREFIX, raw]), format: 'der', type: 'spki' });
}

export function signoffMessage(contentHash: Uint8Array, headHash: Uint8Array): Buffer {
  return Buffer.concat([Buffer.from('sovereign-accounting/signoff/v1\n'), contentHash, headHash]);
}

export function signSignoff(privateKey: KeyObject | string, contentHash: Uint8Array, headHash: Uint8Array): Buffer {
  const k = typeof privateKey === 'string' ? createPrivateKey(privateKey) : privateKey;
  if (k.type !== 'private' || k.asymmetricKeyType !== 'ed25519') fail('INVALID_INPUT', 'signing key must be an ed25519 private key');
  return cryptoSign(null, signoffMessage(contentHash, headHash), k);
}

export function verifySignoff(rawPub: Uint8Array, contentHash: Uint8Array, headHash: Uint8Array, signature: Uint8Array): boolean {
  try {
    return cryptoVerify(null, signoffMessage(contentHash, headHash), publicKeyFromRaw(rawPub), signature);
  } catch {
    return false;
  }
}
