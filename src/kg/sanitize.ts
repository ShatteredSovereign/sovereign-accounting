/**
 * Deterministic zero-LLM text sanitizer and firm-promotion PII guard for the Knowledge Graph
 * (FM-012, FM-013, FM-019, ADR 0016 §6 & §9).
 * Uses strictly O(n) linear scans (no polynomial regexes).
 */
import { scanUntrustedText, type SanitizeFinding } from '../security/sanitizer.ts';
import type { FirmPromotionValidation } from './types.ts';

const ASCII_ZERO = 48;
const ASCII_NINE = 57;
const MIN_ACCOUNT_DIGIT_RUN = 8;
const MIN_CLIENT_HINT_LEN = 3;
const MIN_EMAIL_TAIL_CHARS = 3;

const INJECTION_KINDS: ReadonlySet<string> = new Set([
  'instruction_override',
  'role_hijack',
  'approval_spoof',
  'exfiltration_attempt',
]);

/** Result of sanitizing untrusted text before storing or indexing in the KG. */
export interface KgSanitizeResult {
  readonly cleanText: string;
  readonly flagged: boolean;
  readonly reasons: readonly string[];
}

function redactSpanCaseInsensitive(text: string, needle: string): string {
  const cleanNeedle = needle.trim().toLowerCase();
  if (cleanNeedle === '') return text;
  const lower = text.toLowerCase();
  let idx = lower.indexOf(cleanNeedle);
  if (idx < 0) return text;
  let out = '';
  let cursor = 0;
  while (idx >= 0) {
    out += text.slice(cursor, idx) + '[REDACTED_INJECTION]';
    cursor = idx + cleanNeedle.length;
    idx = lower.indexOf(cleanNeedle, cursor);
  }
  return out + text.slice(cursor);
}

function neutralizeFindings(text: string, findings: readonly SanitizeFinding[]): string {
  let clean = text;
  for (const f of findings) {
    if (INJECTION_KINDS.has(f.kind)) {
      clean = redactSpanCaseInsensitive(clean, f.sample);
    }
  }
  return clean;
}

/**
 * Deterministically strips invisible Unicode / bidi controls and neutralizes
 * prompt-injection directives before any KG node or edge is stored or indexed.
 */
export function sanitizeKgText(raw: string): KgSanitizeResult {
  const scan = scanUntrustedText(raw);
  const clean = neutralizeFindings(scan.cleanText, scan.findings);
  const reasons: string[] = scan.findings.map((f) => f.kind);
  return {
    cleanText: clean.trim(),
    flagged: scan.flagged,
    reasons,
  };
}

function isAsciiDigit(code: number): boolean {
  return code >= ASCII_ZERO && code <= ASCII_NINE;
}

function hasConsecutiveDigits(text: string, minRun: number): boolean {
  let run = 0;
  for (let i = 0; i < text.length; i++) {
    run = isAsciiDigit(text.charCodeAt(i)) ? run + 1 : 0;
    if (run >= minRun) return true;
  }
  return false;
}

function isDigitsSpan(text: string, start: number, len: number): boolean {
  for (let k = 0; k < len; k++) {
    if (!isAsciiDigit(text.charCodeAt(start + k))) return false;
  }
  return true;
}

function matchesGroup(text: string, start: number, lengths: readonly number[], sep: string): boolean {
  let pos = start;
  for (let g = 0; g < lengths.length; g++) {
    const len = lengths[g] ?? 0;
    if (!isDigitsSpan(text, pos, len)) return false;
    pos += len;
    if (g < lengths.length - 1 && text[pos++] !== sep) return false;
  }
  return true;
}

function isDigitBoundary(text: string, start: number, totalLen: number): boolean {
  const before = start > 0 && isAsciiDigit(text.charCodeAt(start - 1));
  const after = start + totalLen < text.length && isAsciiDigit(text.charCodeAt(start + totalLen));
  return !before && !after;
}

function hasDelimitedPattern(text: string, lengths: readonly number[], sep: string): boolean {
  const totalLen = lengths.reduce((a, b) => a + b, 0) + lengths.length - 1;
  for (let i = 0; i + totalLen <= text.length; i++) {
    if (isDigitBoundary(text, i, totalLen) && matchesGroup(text, i, lengths, sep)) return true;
  }
  return false;
}

function hasEmailLikeToken(text: string): boolean {
  for (const token of text.split(/\s+/)) {
    const at = token.indexOf('@');
    if (at <= 0 || at >= token.length - MIN_EMAIL_TAIL_CHARS) continue;
    const dot = token.indexOf('.', at + 1);
    if (dot > at + 1 && dot < token.length - 1) return true;
  }
  return false;
}

function hasClientLocalRef(lower: string): boolean {
  return lower.includes('src:s-') || lower.includes('proposal:') || lower.includes('je:');
}

function checkClientHints(lower: string, hints: readonly string[], reasons: string[]): void {
  for (const rawHint of hints) {
    const hint = rawHint.trim().toLowerCase();
    if (hint.length >= MIN_CLIENT_HINT_LEN && lower.includes(hint)) {
      reasons.push(`client-identifying-term:${hint}`);
    }
  }
}

/**
 * Validates that candidate text for firm-layer promotion contains zero client-identifying
 * data (SSN, EIN, account numbers, phone/email, client-local refs, or client names).
 */
export function validateFirmPromotionText(
  text: string,
  clientHints: readonly string[] = [],
): FirmPromotionValidation {
  const reasons: string[] = [];
  const lower = text.toLowerCase();
  if (hasDelimitedPattern(text, [3, 2, 4], '-')) reasons.push('ssn-pattern');
  if (hasDelimitedPattern(text, [2, 7], '-')) reasons.push('ein-pattern');
  if (hasDelimitedPattern(text, [3, 3, 4], '-') || hasDelimitedPattern(text, [3, 3, 4], '.')) {
    reasons.push('phone-pattern');
  }
  if (hasConsecutiveDigits(text, MIN_ACCOUNT_DIGIT_RUN)) reasons.push('account-or-id-digits');
  if (hasEmailLikeToken(text)) reasons.push('email-address');
  if (hasClientLocalRef(lower)) reasons.push('client-local-ref');
  checkClientHints(lower, clientHints, reasons);
  return { ok: reasons.length === 0, reasons };
}
