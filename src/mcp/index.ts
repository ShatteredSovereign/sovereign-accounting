/** Public API of the zero-dependency airgapped MCP server, Review Queue, and single-source agent instructions. */
export {
  DEFAULT_HIGH_VALUE_CENTS,
  buildReviewQueue,
  extractAgentRulesBlock,
  handleMcpRequest,
  type McpRequest,
  type McpResponse,
  type ReviewQueueItem,
} from './server.ts';
