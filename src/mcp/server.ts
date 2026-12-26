/**
 * Zero-dependency JSON-RPC 2.0 airgapped MCP server handler + single-source agent instructions
 * + risk-triaged proposal Review Queue (ADR 0004, ADR 0009, FM-019, FM-026).
 * Physically exposes ONLY read-only tools + propose_entry; sign, post, shell, arbitrary fs,
 * and web tools do not exist and are rejected fail-closed.
 */
import { readFileSync } from 'node:fs';
import type { Books, EntryDraft, Proposal } from '../core/books.ts';
import { fail, SaError } from '../core/errors.ts';
import { buildBalanceSheet, buildIncomeStatement } from '../core/financial-statements.ts';
import { formatMoney, parseMoney } from '../core/money.ts';
import type { AirgapBoundary } from '../security/airgap.ts';
import { scanUntrustedText } from '../security/sanitizer.ts';
import { invokeGetNeighbors, invokeSearchWorkpapers } from './kg-tools.ts';

/** Risk-triaged proposal item for human Review Queue inspection. */
export interface ReviewQueueItem {
  readonly proposalId: number;
  readonly date: string;
  readonly memo: string;
  readonly maxAbsLineCents: bigint;
  readonly riskLevel: 'high' | 'medium' | 'low';
  readonly reasons: readonly string[];
}

/** Minimal JSON-RPC 2.0 request envelope for MCP tool calls. */
export interface McpRequest {
  readonly jsonrpc: '2.0';
  readonly id: string | number;
  readonly method: string;
  readonly params?: Readonly<Record<string, unknown>>;
}

/** Minimal JSON-RPC 2.0 response envelope for MCP tool calls. */
export interface McpResponse {
  readonly jsonrpc: '2.0';
  readonly id: string | number;
  readonly result?: unknown;
  readonly error?: { readonly code: number; readonly message: string };
}

/** Default high-value threshold ($10,000.00) flagging proposals for priority human review. */
export const DEFAULT_HIGH_VALUE_CENTS = 1_000_000n;
const RPC_INVALID_METHOD = -32601;
const RPC_APP_ERROR = -32000;

/** Extract the canonical "## Rules" section from docs/agent-instructions.md (ADR 0009 §6). */
export function extractAgentRulesBlock(markdownPath: string): string {
  const raw = readFileSync(markdownPath, 'utf8');
  const start = raw.indexOf('## Rules');
  if (start < 0) fail('INVALID_INPUT', 'agent-instructions.md is missing "## Rules" heading');
  const nextHeading = raw.indexOf('\n## ', start + '## Rules'.length);
  return (nextHeading < 0 ? raw.slice(start) : raw.slice(start, nextHeading)).trim();
}

function scanLineMagnitudes(p: Proposal): { maxAbs: bigint; hasSuspense: boolean } {
  let maxAbs = 0n;
  let hasSuspense = false;
  for (const line of p.entry.lines) {
    const amt = BigInt(line.amountCents);
    const abs = amt < 0n ? -amt : amt;
    if (abs > maxAbs) maxAbs = abs;
    if (line.memo?.toLowerCase().includes('uncategorised') === true) hasSuspense = true;
  }
  return { maxAbs, hasSuspense };
}

function resolveRiskLevel(reasons: readonly string[]): 'high' | 'medium' | 'low' {
  if (reasons.includes('untrusted-text-flag') || reasons.includes('high-value')) return 'high';
  return reasons.length > 0 ? 'medium' : 'low';
}

function classifyProposal(p: Proposal, highValueCents: bigint): ReviewQueueItem {
  const { maxAbs, hasSuspense } = scanLineMagnitudes(p);
  const reasons: string[] = [];
  if (hasSuspense) reasons.push('suspense-allocation');
  if (maxAbs >= highValueCents) reasons.push('high-value');
  if (p.entry.cites.some((c) => !c.quoteChecked)) reasons.push('unverified-quote');
  if (scanUntrustedText(p.entry.memo).flagged) reasons.push('untrusted-text-flag');
  return {
    proposalId: p.id,
    date: p.entry.date,
    memo: p.entry.memo,
    maxAbsLineCents: maxAbs,
    riskLevel: resolveRiskLevel(reasons),
    reasons: [...new Set(reasons)],
  };
}

/** Build a risk-triaged Review Queue of open proposals ordered high -> medium -> low risk. */
export function buildReviewQueue(
  books: Books,
  highValueCents: bigint = DEFAULT_HIGH_VALUE_CENTS,
): readonly ReviewQueueItem[] {
  const rank = new Map<string, number>([['high', 0], ['medium', 1], ['low', 2]]);
  return books
    .proposals('open')
    .map((p) => classifyProposal(p, highValueCents))
    .sort((a, b) => (rank.get(a.riskLevel) ?? 2) - (rank.get(b.riskLevel) ?? 2) || a.proposalId - b.proposalId);
}

const MCP_TOOLS = [
  { name: 'books_status', description: 'Read books summary, head hash, and counts (read-only).' },
  { name: 'list_accounts', description: 'List the chart of accounts (read-only).' },
  { name: 'trial_balance', description: 'Compute trial balance and income/balance-sheet summary (read-only).' },
  { name: 'review_queue', description: 'List open proposals triaged by risk and provenance (read-only).' },
  { name: 'propose_entry', description: 'Create a balanced, cited proposal (never signs or posts).' },
  { name: 'search_workpapers', description: 'Search this client engagement KG workpapers with SHA-256 citations (read-only).' },
  { name: 'get_neighbors', description: 'Traverse up to 2 hops from a client KG node with cycle protection (read-only).' },
] as const;

function asString(v: unknown): string {
  return typeof v === 'string' ? v : '';
}

function parseDraftArg(args: Readonly<Record<string, unknown>>): { draft: EntryDraft; by: string } {
  const by = typeof args.by === 'string' ? args.by : fail('INVALID_INPUT', 'propose_entry requires string "by"');
  const date = typeof args.date === 'string' ? args.date : fail('INVALID_INPUT', 'propose_entry requires string "date"');
  const memoRaw = typeof args.memo === 'string' ? args.memo : fail('INVALID_INPUT', 'propose_entry requires string "memo"');
  const scan = scanUntrustedText(memoRaw);
  if (scan.flagged) fail('NOT_ALLOWED', 'propose_entry rejected memo flagged by zero-LLM untrusted-text sanitizer');
  const rawLines = Array.isArray(args.lines) ? args.lines : fail('INVALID_INPUT', 'propose_entry requires array "lines"');
  const rawCites = Array.isArray(args.cites) ? args.cites : fail('INVALID_INPUT', 'propose_entry requires array "cites"');
  const lines = rawLines.map((l: Record<string, unknown>) => ({
    account: asString(l.account),
    amountCents: parseMoney(asString(l.amount)),
  }));
  const cites = rawCites.map((c: Record<string, unknown>) => ({
    source: asString(c.source),
    ...(typeof c.line === 'number' ? { line: c.line } : {}),
    ...(typeof c.quote === 'string' ? { quote: c.quote } : {}),
  }));
  return { by, draft: { date, memo: scan.cleanText, lines, cites } };
}

function invokeAllowedTool(
  books: Books,
  name: string,
  args: Readonly<Record<string, unknown>>,
): unknown {
  if (name === 'books_status') return books.status();
  if (name === 'list_accounts') return books.accounts();
  if (name === 'review_queue') {
    return buildReviewQueue(books).map((r) => ({ ...r, maxAbsLine: formatMoney(r.maxAbsLineCents) }));
  }
  if (name === 'trial_balance') {
    const tb = books.trialBalance();
    const pnl = buildIncomeStatement(tb);
    const bs = buildBalanceSheet(tb);
    return {
      balanced: tb.balanced,
      netIncome: formatMoney(pnl.netIncomeCents),
      totalAssets: formatMoney(bs.totalAssetsCents),
    };
  }
  if (name === 'propose_entry') {
    const { draft, by } = parseDraftArg(args);
    const prop = books.propose(draft, by);
    return { proposalId: prop.id, status: 'open' };
  }
  if (name === 'search_workpapers') return invokeSearchWorkpapers(books, args);
  if (name === 'get_neighbors') return invokeGetNeighbors(books, args);
  fail('NOT_ALLOWED', `unknown or disallowed MCP tool "${name}"`);
}

/**
 * Handle one JSON-RPC 2.0 MCP request inside an AirgapBoundary.
 * Physically refuses sign, post, shell, arbitrary fs, and web tools.
 */
function dispatchMcpMethod(
  books: Books,
  boundary: AirgapBoundary,
  request: McpRequest,
  instructionsText: string,
): McpResponse {
  if (request.method === 'initialize') {
    return {
      jsonrpc: '2.0',
      id: request.id,
      result: { protocolVersion: '2025-03-26', serverInfo: { name: 'sovereign-accounting', version: '0.0.0' }, instructions: instructionsText },
    };
  }
  if (request.method === 'tools/list') {
    return { jsonrpc: '2.0', id: request.id, result: { tools: MCP_TOOLS } };
  }
  if (request.method === 'tools/call') {
    const name = asString(request.params?.name);
    boundary.assertToolAllowed(name);
    const args = (request.params?.arguments ?? {}) as Readonly<Record<string, unknown>>;
    return { jsonrpc: '2.0', id: request.id, result: invokeAllowedTool(books, name, args) };
  }
  return { jsonrpc: '2.0', id: request.id, error: { code: RPC_INVALID_METHOD, message: `unknown method "${request.method}"` } };
}

/** Handle one JSON-RPC 2.0 MCP request inside an AirgapBoundary (never exposes sign/post/shell). */
export function handleMcpRequest(
  books: Books,
  boundary: AirgapBoundary,
  request: McpRequest,
  instructionsText: string,
): McpResponse {
  try {
    return dispatchMcpMethod(books, boundary, request, instructionsText);
  } catch (err) {
    const message = err instanceof SaError || err instanceof Error ? err.message : 'MCP error';
    return { jsonrpc: '2.0', id: request.id, error: { code: RPC_APP_ERROR, message } };
  }
}
