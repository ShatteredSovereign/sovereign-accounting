/**
 * Safe, non-eval recursive-descent inline arithmetic parser for currency/amount inputs
 * (e.g. "=125.50+34.25*2" or "1200/12"). Enforces FM-028 (depth cap) and FM-029 (finite guards).
 */

const MAX_EXPR_LENGTH = 128;
const MAX_PAREN_DEPTH = 16;
const ROUND_SCALE = 10000;

interface ParserState {
  readonly src: string;
  pos: number;
  depth: number;
}

function skipSpaces(st: ParserState): void {
  while (st.pos < st.src.length && st.src[st.pos] === ' ') st.pos += 1;
}

const NUM_TOKEN_RE = /^[0-9]+(?:\.[0-9]+)?/;

function parseNumberToken(st: ParserState): number | null {
  skipSpaces(st);
  const m = NUM_TOKEN_RE.exec(st.src.slice(st.pos));
  if (m === null) return null;
  st.pos += m[0].length;
  const val = Number(m[0]);
  return Number.isFinite(val) ? val : null;
}

function parseParenGroup(st: ParserState): number | null {
  st.depth += 1;
  if (st.depth > MAX_PAREN_DEPTH) return null;
  st.pos += 1;
  const inner = parseAddSub(st);
  skipSpaces(st);
  if (inner === null || st.src[st.pos] !== ')') return null;
  st.pos += 1;
  st.depth -= 1;
  return inner;
}

function parsePrimary(st: ParserState): number | null {
  skipSpaces(st);
  const ch = st.src[st.pos];
  if (ch === '-') {
    st.pos += 1;
    const inner = parsePrimary(st);
    return inner === null ? null : -inner;
  }
  if (ch === '(') return parseParenGroup(st);
  return parseNumberToken(st);
}

function applyBinaryOp(left: number, op: string, right: number | null): number | null {
  if (right === null) return null;
  if (op === '/' && right === 0) return null;
  const val = op === '*' ? left * right : op === '/' ? left / right : op === '+' ? left + right : left - right;
  return Number.isFinite(val) ? val : null;
}

function parseMulDiv(st: ParserState): number | null {
  let acc = parsePrimary(st);
  while (acc !== null) {
    skipSpaces(st);
    const op = st.src[st.pos];
    if (op !== '*' && op !== '/') return acc;
    st.pos += 1;
    acc = applyBinaryOp(acc, op, parsePrimary(st));
  }
  return null;
}

function parseAddSub(st: ParserState): number | null {
  let acc = parseMulDiv(st);
  while (acc !== null) {
    skipSpaces(st);
    const op = st.src[st.pos];
    if (op !== '+' && op !== '-') return acc;
    st.pos += 1;
    acc = applyBinaryOp(acc, op, parseMulDiv(st));
  }
  return null;
}

/**
 * Evaluates a safe inline arithmetic expression (optional leading "=") without eval().
 * Returns null for malformed, overly long, deeply nested, or non-finite inputs.
 */
export function evaluateInlineMath(raw: string): number | null {
  const trimmed = raw.trim();
  if (trimmed === '' || trimmed.length > MAX_EXPR_LENGTH) return null;
  const src = trimmed.startsWith('=') ? trimmed.slice(1) : trimmed;
  const st: ParserState = { src, pos: 0, depth: 0 };
  const result = parseAddSub(st);
  skipSpaces(st);
  if (result === null || st.pos !== st.src.length || !Number.isFinite(result)) return null;
  return Math.round(result * ROUND_SCALE) / ROUND_SCALE;
}
