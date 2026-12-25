/**
 * Public API of the Sovereign Accounting interactive local UI workspace (`sa ui`).
 */
export * from './design-system/index.ts';
export {
  MAX_UI_BODY_BYTES,
  UI_SECURITY_HEADERS,
  assertLoopbackBindHost,
  generateCsrfToken,
  isAllowedHostHeader,
  isAllowedOriginHeader,
  isValidCsrfToken,
} from './security.ts';
export { startSaUiServer, type SaUiServerHandle, type SaUiServerOptions } from './server.ts';
export { renderWorkspaceShellPage, type UiRouteId } from './shell.ts';
export {
  createWorkspaceSession,
  ensureWorkspaceRoot,
  listWorkspaceClients,
  runGuidedSetup,
  switchActiveClient,
  type UiWorkspaceSession,
} from './workspace-state.ts';
export {
  createUiDebugLogger,
  isValidDebugEventKind,
  type UiDebugEventKind,
  type UiDebugLogger,
} from './debug-log.ts';
