/**
 * CLI command `sa mcp-serve` running a stdio newline-delimited JSON-RPC 2.0 loop
 * over the airgapped MCP handler (FM-019, FM-026).
 */
import { createInterface } from 'node:readline';
import { mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import type { Books } from '../core/books.ts';
import {
  extractAgentRulesBlock,
  handleMcpRequest,
  type McpRequest,
  type McpResponse,
} from '../mcp/index.ts';
import { createAirgapBoundary, type AirgapBoundary } from '../security/index.ts';
import { opt, type Ctx } from './context.ts';

const RPC_PARSE_ERROR = -32700;
const RPC_INVALID_REQUEST = -32600;
const DEFAULT_INSTRUCTIONS = 'Agents may read books and propose entries; only humans sign and post.';

/** Processes one raw NDJSON line through the airgapped MCP handler. */
export function processMcpJsonLine(
  books: Books,
  boundary: AirgapBoundary,
  instructionsText: string,
  line: string,
): McpResponse | null {
  const trimmed = line.trim();
  if (trimmed === '') return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return { jsonrpc: '2.0', id: 0, error: { code: RPC_PARSE_ERROR, message: 'invalid JSON' } };
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { jsonrpc: '2.0', id: 0, error: { code: RPC_INVALID_REQUEST, message: 'invalid request object' } };
  }
  const req = parsed as McpRequest;
  return handleMcpRequest(books, boundary, req, instructionsText);
}

/** Runs an injectable NDJSON stdio loop for deterministic testing and live CLI execution. */
export async function runMcpStdioLoop(options: {
  readonly books: Books;
  readonly boundary: AirgapBoundary;
  readonly instructionsText: string;
  readonly lines: AsyncIterable<string>;
  readonly writeLine: (line: string) => void;
}): Promise<number> {
  let handled = 0;
  for await (const line of options.lines) {
    const resp = processMcpJsonLine(options.books, options.boundary, options.instructionsText, line);
    if (resp !== null) {
      options.writeLine(JSON.stringify(resp));
      handled += 1;
    }
  }
  return handled;
}

/** `sa mcp-serve [--intake-dir DIR] [--staging-dir DIR] [--instructions FILE]`. */
export async function mcpServeCommand(c: Ctx, input: NodeJS.ReadableStream = process.stdin): Promise<number> {
  const baseDir = dirname(resolve(c.opts.books));
  const intakeDir = resolve(opt(c, 'intake-dir') ?? join(baseDir, 'intake'));
  const stagingDir = resolve(opt(c, 'staging-dir') ?? join(baseDir, 'staging'));
  mkdirSync(intakeDir, { recursive: true });
  mkdirSync(stagingDir, { recursive: true });
  const boundary = createAirgapBoundary({ intakeDir, stagingDir, network: { allowRemoteByok: false } });
  const instPath = opt(c, 'instructions');
  const instructionsText = instPath === undefined
    ? DEFAULT_INSTRUCTIONS
    : extractAgentRulesBlock(resolve(instPath));
  const rl = createInterface({ input, crlfDelay: Infinity });
  await runMcpStdioLoop({
    books: c.books,
    boundary,
    instructionsText,
    lines: rl,
    writeLine: (line) => { c.io.out(line); },
  });
  return 0;
}
