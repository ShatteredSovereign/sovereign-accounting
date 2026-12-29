import { CPA_PRESENTATION_CSS, CPA_PRESENTATION_JS } from './cpa-presentation.ts';
/**
 * Loopback-only HTTP server for `sa ui`.
 * Enforces 127.0.0.1 bind, Host/Origin/CSRF checks, strict CSP, and optional JSONL debug logging.
 */

import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { handleCoreApiRoute } from './api.ts';
import { createUiDebugLogger, logUiServerError, type UiDebugLogger } from './debug-log.ts';
import { buildDesignSystemCss, renderSovereignEmblemSvg } from './design-system/index.ts';
import {
  assertLoopbackBindHost,
  enforceRequestSecurity,
  generateCsrfToken,
  httpErrorMessage,
  sendJson,
  sendText,
  shouldLogServerError,
} from './security.ts';
import { proxySiblingHttpRequest } from '../modules/index.ts';
import { parsePopoutParams } from '../workspace/index.ts';
import { buildClientAppJs, renderWorkspaceShellPage, type UiRouteId } from './shell.ts';
import type { ByokProviderAdapter } from '../suite/byok/index.ts';
import { createWorkspaceSession, type UiWorkspaceSession } from './workspace-state.ts';
import { EMBEDDED_LICENSE_PUBLIC_KEY } from '../support/license-public-key.ts';

const HTTP_OK = 200;
const HTTP_BAD_REQUEST = 400;
const HTTP_NOT_FOUND = 404;
const FAVICON_SIZE = 32;
const THEME_INIT_JS =
  "(function(){try{var t=window.localStorage&&window.localStorage.getItem('sov-theme');if(t==='light'){document.documentElement.removeAttribute('data-theme');}else if(t==='dark'){document.documentElement.setAttribute('data-theme','dark');}}catch(_e){/* ignore storage restrictions */}})();\n";


/** Startup configuration for the loopback-only `sa ui` server. */
export interface SaUiServerOptions {
  readonly host?: string;
  readonly port?: number;
  readonly dir?: string;
  readonly dataDir?: string;
  readonly booksPath?: string;
  readonly debugLogPath?: string;
  readonly byokAdapter?: ByokProviderAdapter;
  readonly licensePublicKey?: string;
  readonly env?: NodeJS.ProcessEnv;
  readonly platform?: string;
  readonly nodeVersion?: string;
}

/** Running server handle returned by `startSaUiServer`. */
export interface SaUiServerHandle {
  readonly url: string;
  readonly host: string;
  readonly port: number;
  readonly csrfToken: string;
  readonly session: UiWorkspaceSession;
  readonly debugLogPath: string | null;
  close(): Promise<void>;
}

const ROUTE_MAP = new Map<string, UiRouteId>([
  ['/', 'home'],
  ['/transactions', 'transactions'],
  ['/reconcile', 'reconcile'],
  ['/period-close', 'period-close'],
  ['/arap', 'arap'],
  ['/reports', 'reports'],
  ['/firm', 'firm'],
  ['/practice', 'practice'],
  ['/setup', 'setup'],
  ['/settings', 'settings'],
  ['/modules', 'modules'],
  ['/hub', 'hub'],
  ['/license', 'license'],
  ['/firm-server', 'firm-server'],
  ['/ingestion', 'ingestion'],
  ['/onboarding', 'onboarding'],
  ['/help', 'help'],
  ['/help-wiki', 'help'],
]);

interface RequestContext {
  readonly session: UiWorkspaceSession;
  readonly csrfToken: string;
  readonly getPort: () => number;
  readonly cssBody: string;
  readonly jsBody: string;
  readonly debugLogger: UiDebugLogger | null;
}

function dispatchStaticAsset(pathname: string, res: ServerResponse, ctx: RequestContext): boolean {
  if (pathname === '/assets/sovereign.css') {
    sendText(res, HTTP_OK, 'text/css; charset=utf-8', ctx.cssBody + '\n' + CPA_PRESENTATION_CSS);
    return true;
  }
  if (pathname === '/assets/app.js') {
    sendText(res, HTTP_OK, 'application/javascript; charset=utf-8', ctx.jsBody + '\n;\n' + CPA_PRESENTATION_JS);
    return true;
  }
  if (pathname === '/assets/theme-init.js') {
    sendText(res, HTTP_OK, 'application/javascript; charset=utf-8', THEME_INIT_JS);
    return true;
  }
  if (pathname === '/favicon.ico') {
    sendText(res, HTTP_OK, 'image/svg+xml; charset=utf-8', renderSovereignEmblemSvg(FAVICON_SIZE));
    return true;
  }
  return false;
}

async function dispatchApiRoute(
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  ctx: RequestContext,
): Promise<void> {
  const pathname = url.pathname;
  const startMs = Date.now();
  const handled = await handleCoreApiRoute(ctx.session, req, res, {
    pathname,
    searchParams: url.searchParams,
    debugLogger: ctx.debugLogger,
  });
  if (!handled) sendJson(res, HTTP_NOT_FOUND, { error: `Unknown API route: ${pathname}` });
  if (pathname !== '/api/debug-log') {
    ctx.debugLogger?.record('api', {
      method: req.method ?? 'GET',
      route: pathname,
      status: res.statusCode,
      durationMs: Date.now() - startMs,
    });
  }
}

function periodThroughParam(routeId: UiRouteId, url: URL): { readonly periodThrough?: string } {
  if (routeId !== 'period-close') return {};
  const through = url.searchParams.get('through');
  if (through === null || through === '') return {};
  return { periodThrough: through };
}

async function dispatchRequest(req: IncomingMessage, res: ServerResponse, ctx: RequestContext): Promise<void> {
  const port = ctx.getPort();
  if (!enforceRequestSecurity(req, res, port, ctx.csrfToken)) return;
  const url = new URL(req.url ?? '/', `http://127.0.0.1:${String(port)}`);
  const pathname = url.pathname;
  if (dispatchStaticAsset(pathname, res, ctx)) return;
  if (pathname.startsWith('/api/')) {
    await dispatchApiRoute(req, res, url, ctx);
    return;
  }
  if (await proxySiblingHttpRequest(req, res, url, { dataDir: ctx.session.dataDir })) return;
  const routeId = ROUTE_MAP.get(pathname);
  if (routeId) {
    const html = renderWorkspaceShellPage(ctx.session, routeId, ctx.csrfToken, {
      debugEnabled: ctx.debugLogger !== null,
      popout: parsePopoutParams(url.searchParams),
      ...periodThroughParam(routeId, url),
    });
    ctx.debugLogger?.record('nav', { route: pathname, routeId });
    sendText(res, HTTP_OK, 'text/html; charset=utf-8', html);
    return;
  }
  sendJson(res, HTTP_NOT_FOUND, { error: `Not found: ${pathname}` });
}

function handleIncoming(req: IncomingMessage, res: ServerResponse, ctx: RequestContext): void {
  void dispatchRequest(req, res, ctx).catch((err: unknown) => {
    if (shouldLogServerError(err)) logUiServerError(ctx.debugLogger, err);
    if (!res.headersSent) sendJson(res, HTTP_BAD_REQUEST, { error: httpErrorMessage(err) });
  });
}

function listenServer(server: Server, port: number, host: string): Promise<number> {
  return new Promise<number>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      server.off('error', reject);
      resolve((server.address() as AddressInfo).port);
    });
  });
}

function closeServer(server: Server): Promise<void> {
  server.closeAllConnections();
  return new Promise<void>((resolve, reject) => {
    server.close((err) => { if (err) { reject(err); } else { resolve(); } });
  });
}

function applyRuntime(session: UiWorkspaceSession, options: SaUiServerOptions): void {
  if (options.env !== undefined) session.runtimeEnv = options.env;
  if (options.platform !== undefined) session.runtimePlatform = options.platform;
  if (options.nodeVersion !== undefined) session.runtimeNodeVersion = options.nodeVersion;
}

/** Start the loopback-only `sa ui` local HTTP server and return its handle. */
export async function startSaUiServer(options: SaUiServerOptions = {}): Promise<SaUiServerHandle> {
  const host = options.host ?? '127.0.0.1';
  assertLoopbackBindHost(host);
  const requestedPort = options.port ?? 0;
  const session = createWorkspaceSession(options.dir ?? process.cwd(), options.booksPath, options.dataDir, options.byokAdapter);
  session.licensePublicKey = options.licensePublicKey ?? EMBEDDED_LICENSE_PUBLIC_KEY;
  applyRuntime(session, options);
  const csrfToken = generateCsrfToken();
  const debugLogger = createUiDebugLogger(options.debugLogPath);

  let boundPort = requestedPort;
  const ctx: RequestContext = {
    session,
    csrfToken,
    getPort: () => boundPort,
    cssBody: buildDesignSystemCss(),
    jsBody: buildClientAppJs(),
    debugLogger,
  };
  const server = createServer((req, res) => { handleIncoming(req, res, ctx); });
  boundPort = await listenServer(server, requestedPort, host);

  return {
    url: `http://${host}:${String(boundPort)}`,
    host,
    port: boundPort,
    csrfToken,
    session,
    debugLogPath: debugLogger?.path ?? null,
    close: () => closeServer(server),
  };
}
