import { createHash } from 'node:crypto';
import { closeSync, openSync, readSync } from 'node:fs';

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

export function toHex(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString('hex');
}

export function fromHex(hex: string, expectedBytes: number, label: string): Buffer {
  if (!/^[0-9a-f]*$/.test(hex) || hex.length !== expectedBytes * 2) {
    throw new Error(`${label} must be ${expectedBytes * 2} lowercase hex characters`);
  }
  return Buffer.from(hex, 'hex');
}
