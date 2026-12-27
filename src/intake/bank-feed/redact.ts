/**
 * Credential redaction for SimpleFIN Setup Tokens, Access URLs, and Basic-Auth material.
 * Secrets must never appear in stdout, errors, logs, or archives.
 */

const USERINFO_RE = /\/\/([^/@\s]+):([^/@\s]+)@/g;
const BASIC_RE = /\b(Basic|Bearer)\s+[A-Za-z0-9+/=._~-]+/gi;
const ACCESS_URL_RE = /https?:\/\/[^\s"'<>]+/gi;
const LONG_TOKEN_RE = /\b[A-Za-z0-9+/]{24,}={0,2}\b/g;

/** Replaces userinfo, Authorization headers, URLs, and long token-shaped strings. */
export function redactBankFeedSecrets(text: string): string {
  return text
    .replace(USERINFO_RE, '//[redacted]@')
    .replace(BASIC_RE, '$1 [redacted]')
    .replace(ACCESS_URL_RE, '[redacted-url]')
    .replace(LONG_TOKEN_RE, '[redacted-token]');
}

/** Safe error text: never includes Setup Tokens, Access URLs, or embedded credentials. */
export function safeBankFeedErrorMessage(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  return redactBankFeedSecrets(raw);
}

/** Strips username and password from a URL before any diagnostic use. */
export function stripUrlCredentials(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    parsed.username = '';
    parsed.password = '';
    return parsed.toString();
  } catch {
    return '[redacted-url]';
  }
}
