/**
 * Zero-dependency node:http loopback-only (127.0.0.1) read-only viewer server (ADR 0010).
 * Refuses non-loopback binds, refuses non-GET/HEAD methods, and sets strict CSP headers.
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Books } from '../core/books.ts';
import { fail } from '../core/errors.ts';
import { VIEWER_CSP } from './html.ts';
import { buildStaticViewerHtml } from './static-site.ts';

const LOOPBACK_HOST = '127.0.0.1';
const MAX_PORT = 65535;
const HTTP_OK = 200;
const HTTP_NOT_FOUND = 404;
const HTTP_METHOD_NOT_ALLOWED = 405;

/** Options for starting the loopback read-only HTML viewer server. */
export interface ViewerServerOptions {
  readonly host?: string;
  readonly port?: number;
  readonly asOf?: string;
}

/** Running loopback viewer handle with clean shutdown. */
export interface ViewerServerHandle {
  readonly server: Server;
  readonly host: string;
  readonly port: number;
  readonly url: string;
  close(): Promise<void>;
}

interface HttpPayload {
  readonly status: number;
  readonly contentType: string;
  readonly body: string;
  readonly headOnly: boolean;
}

const SECURITY_HEADERS: Readonly<Record<string, string>> = {
  'Content-Security-Policy': VIEWER_CSP,
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Cache-Control': 'no-store',
};

function assertLoopbackOptions(options: ViewerServerOptions): { host: string; port: number } {
  const host = options.host ?? LOOPBACK_HOST;
  if (host !== LOOPBACK_HOST) {
    fail('NOT_ALLOWED', `viewer must bind exclusively to ${LOOPBACK_HOST}, refused "${host}"`);
  }
  const port = options.port ?? 0;
  if (!Number.isFinite(port) || !Number.isInteger(port) || port < 0 || port > MAX_PORT) {
    fail('INVALID_INPUT', `port must be an integer between 0 and ${MAX_PORT}`);
  }
  return { host, port };
}

function sendResponse(res: ServerResponse, payload: HttpPayload): void {
  res.writeHead(payload.status, { ...SECURITY_HEADERS, 'Content-Type': payload.contentType });
  res.end(payload.headOnly ? '' : payload.body);
}

function resolveGetPayload(books: Books, asOf: string | undefined, path: string, headOnly: boolean): HttpPayload {
  if (path === '/' || path === '/index.html') {
    const html = buildStaticViewerHtml(books, asOf === undefined ? {} : { asOf });
    return { status: HTTP_OK, contentType: 'text/html; charset=utf-8', body: html, headOnly };
  }
  if (path === '/health') {
    return { status: HTTP_OK, contentType: 'application/json; charset=utf-8', body: '{"ok":true}', headOnly };
  }
  return { status: HTTP_NOT_FOUND, contentType: 'text/plain; charset=utf-8', body: 'Not Found', headOnly };
}

function routeRequest(
  books: Books,
  asOf: string | undefined,
  req: IncomingMessage,
  res: ServerResponse,
): void {
  const method = req.method ?? 'GET';
  if (method !== 'GET' && method !== 'HEAD') {
    sendResponse(res, {
      status: HTTP_METHOD_NOT_ALLOWED,
      contentType: 'text/plain; charset=utf-8',
      body: 'Method Not Allowed',
      headOnly: false,
    });
    return;
  }
  const path = (req.url ?? '/').split('?')[0] ?? '/';
  sendResponse(res, resolveGetPayload(books, asOf, path, method === 'HEAD'));
}

/** Starts a read-only HTTP viewer bound strictly to 127.0.0.1. */
export async function startLoopbackViewer(
  books: Books,
  options: ViewerServerOptions = {},
): Promise<ViewerServerHandle> {
  const { host, port } = assertLoopbackOptions(options);
  const server = createServer((req, res) => {
    routeRequest(books, options.asOf, req, res);
  });
  await new Promise<void>((resolveListen, rejectListen) => {
    server.once('error', rejectListen);
    server.listen(port, host, () => {
      server.off('error', rejectListen);
      resolveListen();
    });
  });
  const addr = server.address() as AddressInfo;
  return {
    server,
    host,
    port: addr.port,
    url: `http://${host}:${String(addr.port)}/`,
    close: () =>
      new Promise<void>((resolveClose, rejectClose) => {
        server.close((err) => {
          if (err !== undefined) rejectClose(err);
          else resolveClose();
        });
      }),
  };
}
