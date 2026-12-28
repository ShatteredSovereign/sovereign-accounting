/**
 * Rebuilds credit-card rows that PDF extractors emit as TXN_ID / date /
 * description / amount blocks, including blank-line-separated pdftotext output
 * and issuer ids glued to a dashed header rule.
 */
import { matchCardLine, parseAmountToken, readDateToken, readIssuerTxnId } from './card-line.ts';

const MAX_BLOCK_PARTS = 8;

function trimLine(line: string): string {
  return line.replaceAll('\f', '').trim();
}

function isAmountOnly(line: string): boolean {
  return parseAmountToken(line) !== null && matchCardLine(line) === null && readDateToken(line, 0) === null;
}

function startsCardBlock(line: string): boolean {
  if (readIssuerTxnId(line) !== null) return true;
  return matchCardLine(line) === null && readDateToken(line, 0) !== null;
}

function joinedBlock(parts: readonly string[]): string {
  return parts.join(' ');
}

function blockComplete(parts: readonly string[]): boolean {
  return matchCardLine(joinedBlock(parts)) !== null;
}

function collectBlock(lines: readonly string[], start: number): { readonly text: string; readonly next: number } | null {
  const first = trimLine(lines[start] ?? '');
  if (!startsCardBlock(first)) return null;
  const parts = [first];
  let i = start + 1;
  while (i < lines.length && parts.length < MAX_BLOCK_PARTS && !blockComplete(parts)) {
    const next = trimLine(lines[i] ?? '');
    if (next === '') {
      i += 1;
      continue;
    }
    if (parts.length > 1 && (startsCardBlock(next) || readIssuerTxnId(next) !== null) && !isAmountOnly(next)) break;
    parts.push(next);
    i += 1;
  }
  if (!blockComplete(parts)) return null;
  return { text: joinedBlock(parts), next: i };
}

/**
 * Joins multi-line issuer blocks into one parseable card line. Complete
 * single-line rows and unrelated text are left unchanged.
 */
export function reconstructCardTxnBlocks(text: string): string {
  const lines = text.split(/\r?\n/);
  const out: string[] = [];
  let i = 0;
  while (i < lines.length) {
    const raw = lines[i] ?? '';
    const trimmed = trimLine(raw);
    if (trimmed === '') {
      out.push(raw);
      i += 1;
      continue;
    }
    const block = collectBlock(lines, i);
    if (block === null) {
      out.push(raw);
      i += 1;
      continue;
    }
    out.push(block.text);
    i = block.next;
  }
  return out.join('\n');
}
