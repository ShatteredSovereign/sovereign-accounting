/**
 * Cryptographic hashing helpers and versioned algorithm identifiers.
 * Algorithms are recorded per record so future versions can upgrade without rewriting history.
 */
import { createHash } from 'node:crypto';
import { closeSync, openSync, readSync } from 'node:fs';

/** Computes a SHA-256 digest over a UTF-8 string or byte array. */
export function sha256(data: string | Uint8Array): Buffer {
  return createHash('sha256').update(data).digest();
}

/** Hash a file in 1 MiB chunks so large scans do not have to fit in memory. */
export function hashFile(path: string): { sha256: Buffer; bytes: number } {
  const hash = createHash('sha256');
  const fd = openSync(path, 'r');
  const buf = Buffer.allocUnsafe(1 << 20);
  let bytes = 0;
  try {
    for (;;) {
      const n = readSync(fd, buf, 0, buf.length, null);
      if (n === 0) break;
      hash.update(buf.subarray(0, n));
      bytes += n;
    }
  } finally {
    closeSync(fd);
  }
  return { sha256: hash.digest(), bytes };
}

/** Encodes raw bytes as a lowercase hexadecimal string. */
export function toHex(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString('hex');
}

/** Decodes a fixed-length lowercase hexadecimal string into a Buffer. */
export function fromHex(hex: string, expectedBytes: number, label: string): Buffer {
  if (!/^[0-9a-f]*$/.test(hex) || hex.length !== expectedBytes * 2) {
    throw new Error(`${label} must be ${expectedBytes * 2} lowercase hex characters`);
  }
  return Buffer.from(hex, 'hex');
}

/** Current journal hash-chain format version. */
export const CHAIN_FORMAT = 1;
/** SHA-256 hash algorithm identifier recorded on journal rows and sign-offs. */
export const HASH_SHA256 = 'sha256';
/** Current sign-off record format version. */
export const SIGNOFF_FORMAT = 1;
/** Unsigned sign-off algorithm identifier. */
export const SIG_NONE = 'none';
/** Ed25519 cryptographic signature algorithm identifier. */
export const SIG_ED25519 = 'ed25519';
/** Format version of an extraction record (P1). */
export const EXTRACTION_FORMAT = 1;

/** Hash algorithms this version can verify. */
export const KNOWN_HASH_ALGS: ReadonlySet<string> = new Set([HASH_SHA256]);
/** Signature algorithms this version can verify. 'none' means the sign-off carries no signature. */
export const KNOWN_SIG_ALGS: ReadonlySet<string> = new Set([SIG_NONE, SIG_ED25519]);
