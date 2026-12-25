/**
 * Public API of the P2 loopback read-only local HTML viewer (ADR 0010).
 */
export { VIEWER_CSP, escapeHtml, hashLink, htmlTable, safeAnchorToken, wrapViewerDocument } from './html.ts';
export {
  buildStaticViewerHtml,
  checkHtmlLinks,
  type HtmlLinkCheckResult,
  type ViewerRenderOptions,
} from './static-site.ts';
export {
  startLoopbackViewer,
  type ViewerServerHandle,
  type ViewerServerOptions,
} from './server.ts';
