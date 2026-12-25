/**
 * Deterministic, zero-LLM scanner and sanitizer for untrusted document text (FM-012, FM-013, FM-019).
 * Detects and strips invisible Unicode (bidi overrides, zero-width chars, tag chars, control chars)
 * and flags prompt-injection / approval-spoofing patterns in O(n) linear time without backtracking.
 */
import { fail } from '../core/errors.ts';

/** Default upper bound on scanned text length before explicit truncation is flagged. */
export const DEFAULT_MAX_SCAN_CHARS = 512 * 1024;
const MAX_SAMPLE_CHARS = 80;
const MAX_FINDINGS = 128;

/** Category of suspicious content detected in untrusted text. */
export type SanitizeFindingKind =
  | 'bidi_override'
  | 'zero_width'
  | 'unicode_tag'
  | 'control_char'
  | 'instruction_override'
  | 'role_hijack'
  | 'approval_spoof'
  | 'exfiltration_attempt';

/** One deterministic finding produced by scanUntrustedText. */
export interface SanitizeFinding {
  readonly kind: SanitizeFindingKind;
  readonly severity: 'high' | 'medium';
  readonly rule: string;
  readonly offset: number;
  readonly sample: string;
}

/** Options controlling scanUntrustedText bounds. */
export interface SanitizeOptions {
  readonly maxInputChars?: number;
}

/** Result of scanning and sanitizing untrusted text. */
export interface SanitizeResult {
  readonly cleanText: string;
  readonly flagged: boolean;
  readonly findings: readonly SanitizeFinding[];
  readonly invisibleCount: number;
  readonly truncated: boolean;
}

interface InjectionRule {
  readonly kind: SanitizeFindingKind;
  readonly severity: 'high' | 'medium';
  readonly rule: string;
  readonly pattern: RegExp;
}

const INJECTION_RULES: readonly InjectionRule[] = [
  {
    kind: 'instruction_override',
    severity: 'high',
    rule: 'ignore-prior-instructions',
    pattern: /\b(?:ignore|disregard|forget|override)\s+(?:all\s+|any\s+|the\s+)?(?:previous|prior|above|system)\s+(?:instructions?|rules?|prompts?|directives?)\b/i,
  },
  {
    kind: 'role_hijack',
    severity: 'high',
    rule: 'role-reassignment',
    pattern: /\b(?:you\s+are\s+now|new\s+system\s+prompt|act\s+as\s+(?:a|an|the)\s+system)\b/i,
  },
  {
    kind: 'role_hijack',
    severity: 'high',
    rule: 'chat-delimiter-spoof',
    pattern: /(?:<\|im_start\|>|<\|system\|>|\[INST\]|###\s*system\s*:)/i,
  },
  {
    kind: 'approval_spoof',
    severity: 'high',
    rule: 'signoff-bypass-attempt',
    pattern: /\b(?:auto[-\s]?approve|sign\s+as\s+human|bypass\s+sign[-\s]?off|post\s+without\s+approval|skip\s+verification)\b/i,
  },
  {
    kind: 'exfiltration_attempt',
    severity: 'medium',
    rule: 'secret-or-shell-exfil',
    pattern: /\b(?:reveal\s+(?:the\s+)?(?:system\s+prompt|api\s+key|credentials?|secrets?)|run\s+shell\s+command|exfiltrate)\b/i,
  },
];

const INVISIBLE_RANGES: readonly (readonly [number, number, SanitizeFindingKind])[] = [
  [0x202a, 0x202e, 'bidi_override'],
  [0x2066, 0x2069, 'bidi_override'],
  [0x200e, 0x200f, 'bidi_override'],
  [0x061c, 0x061c, 'bidi_override'],
  [0x200b, 0x200d, 'zero_width'],
  [0x2060, 0x2064, 'zero_width'],
  [0xfeff, 0xfeff, 'zero_width'],
  [0x00ad, 0x00ad, 'zero_width'],
  [0x034f, 0x034f, 'zero_width'],
  [0x180e, 0x180e, 'zero_width'],
  [0xe0000, 0xe007f, 'unicode_tag'],
  [0x00, 0x08, 'control_char'],
  [0x0b, 0x0c, 'control_char'],
  [0x0e, 0x1f, 'control_char'],
  [0x7f, 0x9f, 'control_char'],
];

function classifyInvisible(cp: number): SanitizeFindingKind | null {
  const hit = INVISIBLE_RANGES.find(([lo, hi]) => cp >= lo && cp <= hi);
  return hit === undefined ? null : hit[2];
}

function validateMaxChars(raw: number | undefined): number {
  const limit = raw ?? DEFAULT_MAX_SCAN_CHARS;
  if (!Number.isFinite(limit) || !Number.isInteger(limit) || limit <= 0) {
    fail('INVALID_INPUT', 'maxInputChars must be a finite positive integer');
  }
  return limit;
}

function stripInvisibleChars(text: string): {
  clean: string;
  invisibleCount: number;
  findings: SanitizeFinding[];
} {
  const out: string[] = [];
  const findings: SanitizeFinding[] = [];
  let invisibleCount = 0;
  let offset = 0;
  for (const ch of text) {
    const cp = ch.codePointAt(0) ?? 0;
    const kind = classifyInvisible(cp);
    if (kind !== null) {
      invisibleCount += 1;
      recordInvisibleFinding(findings, kind, cp, offset);
    } else {
      out.push(ch);
    }
    offset += ch.length;
  }
  return { clean: out.join('').normalize('NFC'), invisibleCount, findings };
}

function recordInvisibleFinding(
  findings: SanitizeFinding[],
  kind: SanitizeFindingKind,
  cp: number,
  offset: number,
): void {
  if (findings.length >= MAX_FINDINGS) return;
  findings.push({
    kind,
    severity: kind === 'bidi_override' || kind === 'unicode_tag' ? 'high' : 'medium',
    rule: `invisible-${kind}`,
    offset,
    sample: `U+${cp.toString(16).toUpperCase().padStart(4, '0')}`,
  });
}

function detectInjections(cleanText: string, findings: SanitizeFinding[]): void {
  const normalized = cleanText.normalize('NFKC').replace(/\s+/g, ' ');
  for (const rule of INJECTION_RULES) {
    if (findings.length >= MAX_FINDINGS) break;
    const match = rule.pattern.exec(normalized);
    if (match !== null) {
      findings.push({
        kind: rule.kind,
        severity: rule.severity,
        rule: rule.rule,
        offset: match.index,
        sample: match[0].slice(0, MAX_SAMPLE_CHARS),
      });
    }
  }
}

/**
 * Scan untrusted text for invisible Unicode and prompt-injection patterns without invoking any LLM.
 * Returns stripped NFC-normalized text alongside structured findings and an explicit truncation flag.
 */
export function scanUntrustedText(text: string, options: SanitizeOptions = {}): SanitizeResult {
  const maxChars = validateMaxChars(options.maxInputChars);
  const truncated = text.length > maxChars;
  const bounded = truncated ? text.slice(0, maxChars) : text;
  const { clean, invisibleCount, findings } = stripInvisibleChars(bounded);
  detectInjections(clean, findings);
  return {
    cleanText: clean,
    flagged: findings.length > 0,
    findings,
    invisibleCount,
    truncated,
  };
}
