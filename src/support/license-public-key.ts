/**
 * Resolves the Ed25519 license verification public key. The public key is not
 * a secret. Resolution never contacts a server.
 */
import { readSmallFile } from './safe-files.ts';

/**
 * Production Infinite Systems LLC Ed25519 public verification key (raw 32-byte
 * base64url). Tests and operators may still override it with
 * `--public-key-file`, `SOVEREIGN_LICENSE_PUBLIC_KEY`, or an explicit session option.
 */
export const EMBEDDED_LICENSE_PUBLIC_KEY = '_iYZmfKxGXABBr_iJ0CnDiTjaQaJOW7SZn9J50yg6LQ';

/** SHA-256 of the raw 32-byte production Ed25519 public key. */
export const EMBEDDED_LICENSE_PUBLIC_KEY_SHA256 =
  '74d65266fa2161c48c1772d89241ca4c1fa374d7a24eb7806839d21573742965';

const MAX_PUBLIC_KEY_FILE_BYTES = 8 * 1024;

function nonEmpty(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  const trimmed = value.trim();
  return trimmed === '' ? undefined : trimmed;
}

function fromFile(path: string | undefined): string | undefined {
  if (path === undefined) return undefined;
  return nonEmpty(readSmallFile(path, MAX_PUBLIC_KEY_FILE_BYTES) ?? undefined);
}

/** Inputs that may override the embedded production verification key. */
export interface LicensePublicKeySources {
  readonly explicit?: string | undefined;
  readonly publicKeyFile?: string | undefined;
  readonly envValue?: string | undefined;
}

/**
 * Loads the verification public key from an explicit value, a file, the
 * environment, or the embedded production constant.
 */
export function resolveLicensePublicKey(sources: LicensePublicKeySources = {}): string {
  return nonEmpty(sources.explicit)
    ?? fromFile(sources.publicKeyFile)
    ?? nonEmpty(sources.envValue)
    ?? EMBEDDED_LICENSE_PUBLIC_KEY;
}

/** Resolves the UI/CLI verification key from explicit, file, env, then the embedded key. */
export function resolveRuntimeLicensePublicKey(
  explicit?: string,
  publicKeyFile?: string,
  envValue?: string,
): string {
  return resolveLicensePublicKey({
    ...(explicit === undefined ? {} : { explicit }),
    ...(publicKeyFile === undefined ? {} : { publicKeyFile }),
    ...(envValue === undefined ? {} : { envValue }),
  });
}
