/**
 * Configurable per-firm archive folder pattern matcher (maps messy legacy folder names
 * like "1234 - Smith", "Smith_1234a", "1234-01_Acme" to registered clients without silent guessing).
 */
import { fail } from '../core/errors.ts';
import { normalizeClientNumber } from './store.ts';
import type {
  AmbiguousArchiveFolder,
  ArchiveFolderMatchPreview,
  ClientRecord,
  MatchedArchiveFolder,
} from './types.ts';

const MAX_PATTERN_LENGTH = 128;

/** Options for matchArchiveFolders(). */
export interface ArchiveFolderMatchOptions {
  /** Optional simple capture-group regex extracting a client token from a folder name. */
  readonly customPattern?: string;
}

interface CandidateHit {
  readonly client: ClientRecord;
  readonly matchedOn: MatchedArchiveFolder['matchedOn'];
  readonly matchedToken: string;
}

function trimEdgeDelims(token: string): string {
  let start = 0;
  let end = token.length;
  while (start < end && (token[start] === '-' || token[start] === '.')) start += 1;
  while (end > start && (token[end - 1] === '-' || token[end - 1] === '.')) end -= 1;
  return token.slice(start, end);
}

function splitTokens(folderName: string): ReadonlySet<string> {
  const raw = folderName.split(/[\s_/|()[\],;]+/);
  const out = new Set<string>();
  for (const token of raw) {
    const cleaned = trimEdgeDelims(token);
    if (cleaned.length > 0) out.add(cleaned.toUpperCase());
  }
  return out;
}

const QUANT_CHARS = new Set<string>(['+', '*', '{']);

function segmentHasNestedQuant(seg: string): boolean {
  const closeIdx = seg.indexOf(')');
  if (closeIdx < 0) return false;
  const inside = seg.slice(0, closeIdx);
  const after = seg[closeIdx + 1] ?? '';
  return (inside.includes('+') || inside.includes('*')) && QUANT_CHARS.has(after);
}

function hasNestedQuantifier(pattern: string): boolean {
  return pattern.split('(').slice(1).some(segmentHasNestedQuant);
}

function buildCustomRegex(pattern?: string): RegExp | null {
  if (!pattern || pattern.trim().length === 0) return null;
  const trimmed = pattern.trim();
  if (trimmed.length > MAX_PATTERN_LENGTH) {
    fail('INVALID_INPUT', `customPattern exceeds max length of ${MAX_PATTERN_LENGTH} chars`);
  }
  if (hasNestedQuantifier(trimmed)) {
    fail('INVALID_INPUT', 'customPattern rejected due to nested quantifier risk (FM-013)');
  }
  return new RegExp(trimmed, 'i');
}

function addCustomPatternHits(
  folderName: string,
  clients: readonly ClientRecord[],
  customRe: RegExp | null,
  byClient: Map<string, CandidateHit>,
): void {
  if (!customRe) return;
  const m = customRe.exec(folderName);
  const extracted = m ? (m[1] ?? m[0]).trim().toUpperCase() : '';
  if (extracted.length === 0) return;
  for (const c of clients) {
    if (normalizeClientNumber(c.clientNumber) === extracted) {
      byClient.set(c.uuid, { client: c, matchedOn: 'customPattern', matchedToken: extracted });
    }
  }
}

function matchClientByTokens(client: ClientRecord, tokens: ReadonlySet<string>): CandidateHit | null {
  const normNum = normalizeClientNumber(client.clientNumber);
  if (tokens.has(normNum)) {
    return { client, matchedOn: 'clientNumber', matchedToken: normNum };
  }
  const aliasHit = client.externalAliases.find((a) => tokens.has(a.externalId.trim().toUpperCase()));
  if (!aliasHit) return null;
  return { client, matchedOn: 'externalAlias', matchedToken: aliasHit.externalId };
}

function matchFolderCandidates(
  folderName: string,
  clients: readonly ClientRecord[],
  customRe: RegExp | null,
): readonly CandidateHit[] {
  const byClient = new Map<string, CandidateHit>();
  addCustomPatternHits(folderName, clients, customRe, byClient);
  const tokens = splitTokens(folderName);
  for (const c of clients) {
    if (byClient.has(c.uuid)) continue;
    const hit = matchClientByTokens(c, tokens);
    if (hit) byClient.set(c.uuid, hit);
  }
  return [...byClient.values()];
}

/**
 * Previews how existing messy firm archive folder names map to registered clients.
 * Flags ambiguous multi-client matches and unmatched folders instead of guessing silently.
 */
export function matchArchiveFolders(
  clients: readonly ClientRecord[],
  folderNames: readonly string[],
  options: ArchiveFolderMatchOptions = {},
): ArchiveFolderMatchPreview {
  const customRe = buildCustomRegex(options.customPattern);
  const matched: MatchedArchiveFolder[] = [];
  const ambiguous: AmbiguousArchiveFolder[] = [];
  const unmatched: string[] = [];

  for (const folderName of folderNames) {
    const hits = matchFolderCandidates(folderName, clients, customRe);
    if (hits.length === 1 && hits[0] !== undefined) {
      const hit = hits[0];
      matched.push({
        folderName,
        clientUuid: hit.client.uuid,
        clientNumber: hit.client.clientNumber,
        displayName: hit.client.displayName,
        matchedOn: hit.matchedOn,
        matchedToken: hit.matchedToken,
      });
    } else if (hits.length > 1) {
      ambiguous.push({
        folderName,
        candidateUuids: hits.map((h) => h.client.uuid),
        candidateNumbers: hits.map((h) => h.client.clientNumber),
        reason: `matched ${hits.length} clients (${hits.map((h) => h.client.clientNumber).join(', ')})`,
      });
    } else {
      unmatched.push(folderName);
    }
  }
  return { matched, ambiguous, unmatched };
}
