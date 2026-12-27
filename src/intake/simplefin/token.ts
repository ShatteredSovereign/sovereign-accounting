/**
 * SimpleFIN Setup Token decode. The token is Base64 of an HTTPS claim URL.
 * The raw token is never included in thrown messages.
 */
import { fail } from '../../core/errors.ts';
import { assertSafeSimpleFinUrl } from '../bank-feed/ssrf.ts';
import type { SimpleFinNetworkPolicy } from '../bank-feed/types.ts';

const MAX_SETUP_TOKEN_CHARS = 8_192;
const BASE64_RE = /^[A-Za-z0-9+/]+={0,2}$/;

function decodeBase64Token(token: string): string {
  if (!BASE64_RE.test(token) || token.length % 4 !== 0) {
    fail('INVALID_INPUT', 'SimpleFIN Setup Token is not valid Base64');
  }
  let decoded: string;
  try {
    decoded = Buffer.from(token, 'base64').toString('utf8');
  } catch {
    fail('INVALID_INPUT', 'SimpleFIN Setup Token could not be decoded');
  }
  if (decoded.trim() === '' || decoded.includes('\0')) {
    fail('INVALID_INPUT', 'SimpleFIN Setup Token decoded to an empty or invalid claim URL');
  }
  return decoded.trim();
}

/** Decodes a user-pasted Setup Token and returns a validated HTTPS claim URL. */
export async function decodeSimpleFinSetupToken(
  rawToken: string,
  policy: SimpleFinNetworkPolicy = {},
): Promise<string> {
  const token = rawToken.trim();
  if (token === '') fail('INVALID_INPUT', 'SimpleFIN Setup Token is required');
  if (token.length > MAX_SETUP_TOKEN_CHARS) fail('INVALID_INPUT', 'SimpleFIN Setup Token is too long');
  const claimUrl = decodeBase64Token(token);
  await assertSafeSimpleFinUrl(claimUrl, policy, 'claim');
  return claimUrl;
}
