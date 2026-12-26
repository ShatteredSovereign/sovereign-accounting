/**
 * Same-origin loopback reverse proxy for embedding full sibling Sovereign Suite Web UIs
 * inside the sovereign-accounting hub at /hub/<slug>/... without relaxing CSP to external origins.
 * Enforces strict loopback targets, path-traversal guards, header sanitization, and bounded bodies.
 */
import { request as httpRequest, type IncomingMessage, type ServerResponse } from 'node:http';
import {
  getSiblingAppDescriptor,
  isSiblingAppSlug,
  loadSiblingEndpoints,
  validateLoopbackEndpointUrl,
  type SiblingAppDescriptor,
  type SiblingAppSlug,
} from './sibling-hub.ts';

/** Parsed /hub/<slug>/<subpath> route descriptor. */
export interface SiblingProxyRoute {
  readonly slug: SiblingAppSlug;
  readonly subPath: string;
}

/** Options controlling the loopback sibling reverse proxy. */
export interface SiblingProxyOptions {
  readonly dataDir: string;
  readonly maxRequestBytes?: number;
  readonly maxResponseBytes?: number;
  readonly timeoutMs?: number;
}

const HUB_PREFIX = '/hub/';
const DEFAULT_MAX_REQ_BYTES = 2 * 1024 * 1024;
const DEFAULT_MAX_RES_BYTES = 8 * 1024 * 1024;
const DEFAULT_UPSTREAM_TIMEOUT_MS = 10_000;
const HTTP_OK = 200;
const HTTP_BAD_REQUEST = 400;
const HTTP_TOO_LARGE = 413;
const HTTP_BAD_GATEWAY = 502;
const HTTP_SERVICE_UNAVAILABLE = 503;

const BLOCKED_UPSTREAM_HEADERS: ReadonlySet<string> = new Set([
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailers',
  'transfer-encoding',
  'upgrade',
  'cookie',
  'set-cookie',
  'x-frame-options',
  'content-security-policy',
  'content-length',
]);

const ALLOWED_FORWARD_REQ_HEADERS: ReadonlySet<string> = new Set([
  'accept',
  'accept-language',
  'content-type',
  'x-sovereign-csrf',
]);

const PROXY_SECURITY_HEADERS: Readonly<Record<string, string>> = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'SAMEORIGIN',
  'Referrer-Policy': 'no-referrer',
  'Cache-Control': 'no-store',
  'Content-Security-Policy': "frame-ancestors 'self'",
};

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function decodePathOrTrap(subPath: string): string {
  try {
    return decodeURIComponent(subPath);
  } catch {
    // intentional-fallback: malformed percent-encoding is rejected fail-closed as traversal.
    return '..';
  }
}

function hasUnsafePathToken(subPath: string): boolean {
  if (subPath.includes('\0') || subPath.includes('\r') || subPath.includes('\n')) return true;
  if (subPath.includes('\\')) return true;
  return decodePathOrTrap(subPath).split('/').some((seg) => seg === '..');
}

/** Parses /hub/<slug> or /hub/<slug>/<subpath>, failing closed on unknown slugs or traversal paths. */
export function parseHubProxyPath(pathname: string): SiblingProxyRoute | null {
  if (!pathname.startsWith(HUB_PREFIX)) return null;
  const rest = pathname.slice(HUB_PREFIX.length);
  const slashIdx = rest.indexOf('/');
  const rawSlug = slashIdx < 0 ? rest : rest.slice(0, slashIdx);
  if (!isSiblingAppSlug(rawSlug)) return null;
  const subPath = slashIdx < 0 ? '/' : rest.slice(slashIdx) || '/';
  if (hasUnsafePathToken(subPath)) return null;
  return { slug: rawSlug, subPath };
}

/** Injects a <base href="/hub/<slug>/"> tag into proxied sibling HTML so relative assets resolve cleanly. */
export function rewriteSiblingHtml(html: string, slug: SiblingAppSlug): string {
  const baseTag = `<base href="/hub/${slug}/">`;
  if (/<base\b/i.test(html)) return html;
  const headMatch = /<head\b[^>]*>/i.exec(html);
  if (headMatch !== null) {
    const insertAt = headMatch.index + headMatch[0].length;
    return html.slice(0, insertAt) + baseTag + html.slice(insertAt);
  }
  return baseTag + html;
}

/** Renders an actionable local fallback page when a sibling UI is not configured or not running. */
export function renderSiblingOfflinePage(
  desc: SiblingAppDescriptor,
  endpointUrl: string | null,
  reason: string,
): string {
  const cmd = `${desc.cliBin} ui --port ${String(desc.defaultPort)}`;
  const endpointLine = endpointUrl === null
    ? 'No loopback endpoint is registered for this sibling module yet.'
    : `Configured loopback endpoint: <code>${escapeHtml(endpointUrl)}</code>`;
  return [
    '<!doctype html><html lang="en"><head><meta charset="utf-8">',
    `<title>${escapeHtml(desc.name)} — Sovereign Hub</title>`,
    '<link rel="stylesheet" href="/assets/sovereign.css">',
    '</head><body class="sov-offline-body"><main class="sov-card">',
    `<h2>${escapeHtml(desc.name)} (${escapeHtml(desc.packageName)}) is offline</h2>`,
    `<p>${escapeHtml(desc.description)}</p>`,
    `<p>${endpointLine}</p>`,
    `<p><strong>Status:</strong> ${escapeHtml(reason)}</p>`,
    `<p>Start the local module UI with: <code>${escapeHtml(cmd)}</code></p>`,
    '<p>Then register its loopback URL on the <a href="/hub" target="_top">Sibling UI Hub</a> screen.</p>',
    '</main></body></html>',
  ].join('');
}

function readBoundedRequestBody(req: IncomingMessage, maxBytes: number): Promise<Buffer | null> {
  return new Promise<Buffer | null>((resolve) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let settled = false;
    const finish = (buf: Buffer | null): void => {
      if (settled) return;
      settled = true;
      resolve(buf);
    };
    req.on('data', (chunk: Buffer) => {
      total += chunk.byteLength;
      if (total > maxBytes) finish(null);
      else if (!settled) chunks.push(chunk);
    });
    req.on('end', () => { finish(Buffer.concat(chunks)); });
    req.on('error', () => { finish(null); });
  });
}

function filterHeaders(
  headers: IncomingMessage['headers'],
  predicate: (lowerKey: string) => boolean,
  base: Record<string, string>,
): Record<string, string> {
  const out: Record<string, string> = { ...base };
  for (const [key, val] of Object.entries(headers)) {
    const lower = key.toLowerCase();
    if (predicate(lower) && typeof val === 'string') out[lower] = val;
  }
  return out;
}

function sendOfflineFallback(
  res: ServerResponse,
  status: number,
  desc: SiblingAppDescriptor,
  details: { readonly endpointUrl: string | null; readonly reason: string },
): void {
  const html = renderSiblingOfflinePage(desc, details.endpointUrl, details.reason);
  res.writeHead(status, { ...PROXY_SECURITY_HEADERS, 'Content-Type': 'text/html; charset=utf-8' });
  res.end(html);
}

interface ForwardSpec {
  readonly target: URL;
  readonly route: SiblingProxyRoute;
  readonly search: string;
  readonly method: string;
  readonly reqHeaders: Record<string, string>;
  readonly body: Buffer;
  readonly maxResponseBytes: number;
  readonly timeoutMs: number;
  readonly desc: SiblingAppDescriptor;
}

function finishUpstreamResponse(upRes: IncomingMessage, chunks: readonly Buffer[], spec: ForwardSpec, res: ServerResponse): void {
  const headers = filterHeaders(upRes.headers, (k) => !BLOCKED_UPSTREAM_HEADERS.has(k), PROXY_SECURITY_HEADERS);
  const contentType = (upRes.headers['content-type'] ?? '').toLowerCase();
  const rawBuf = Buffer.concat(chunks);
  const finalBuf = contentType.includes('text/html')
    ? Buffer.from(rewriteSiblingHtml(rawBuf.toString('utf8'), spec.route.slug), 'utf8')
    : rawBuf;
  res.writeHead(upRes.statusCode ?? HTTP_OK, headers);
  res.end(finalBuf);
}

function sendProxyJson(res: ServerResponse, status: number, error: string): void {
  res.writeHead(status, { ...PROXY_SECURITY_HEADERS, 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify({ error }));
}

function sendGatewayError(res: ServerResponse, spec: ForwardSpec, reason: string): void {
  if (res.headersSent) return;
  sendOfflineFallback(res, HTTP_BAD_GATEWAY, spec.desc, { endpointUrl: spec.target.origin, reason });
}

function attachUpstreamResponse(
  upRes: IncomingMessage,
  spec: ForwardSpec,
  res: ServerResponse,
  done: () => void,
): void {
  const chunks: Buffer[] = [];
  let total = 0;
  let overflowed = false;
  upRes.on('data', (chunk: Buffer) => {
    total += chunk.byteLength;
    if (total <= spec.maxResponseBytes) { chunks.push(chunk); return; }
    overflowed = true;
    upRes.destroy();
    sendGatewayError(res, spec, 'Upstream response exceeded size cap');
    done();
  });
  upRes.on('end', () => {
    if (!overflowed) finishUpstreamResponse(upRes, chunks, spec, res);
    done();
  });
  upRes.on('error', (err: Error) => { sendGatewayError(res, spec, err.message); done(); });
}

function forwardToUpstream(spec: ForwardSpec, res: ServerResponse): Promise<void> {
  return new Promise<void>((resolve) => {
    let settled = false;
    const done = (): void => { if (!settled) { settled = true; resolve(); } };
    const upReq = httpRequest(
      {
        hostname: spec.target.hostname,
        port: Number.parseInt(spec.target.port, 10),
        path: `${spec.route.subPath}${spec.search}`,
        method: spec.method,
        headers: spec.reqHeaders,
        timeout: spec.timeoutMs,
      },
      (upRes) => { attachUpstreamResponse(upRes, spec, res, done); },
    );
    upReq.on('timeout', () => { upReq.destroy(); sendGatewayError(res, spec, 'Upstream request timed out'); done(); });
    upReq.on('error', (err: Error) => { sendGatewayError(res, spec, err.message); done(); });
    if (spec.body.byteLength > 0) upReq.write(spec.body);
    upReq.end();
  });
}

function resolveConfiguredTarget(
  dataDir: string,
  slug: SiblingAppSlug,
  res: ServerResponse,
): { readonly desc: SiblingAppDescriptor; readonly target: URL } | null {
  const desc = getSiblingAppDescriptor(slug);
  if (desc === undefined) return null;
  const record = loadSiblingEndpoints(dataDir).get(slug);
  if (record === undefined) {
    sendOfflineFallback(res, HTTP_SERVICE_UNAVAILABLE, desc, { endpointUrl: null, reason: 'Endpoint not configured' });
    return null;
  }
  return { desc, target: new URL(validateLoopbackEndpointUrl(record.baseUrl)) };
}

/**
 * Proxies an HTTP request for /hub/<slug>/... to the configured loopback sibling UI.
 * Returns true if the URL matched /hub/<slug>..., or false if the caller should continue routing.
 */
function buildForwardSpec(
  req: IncomingMessage,
  url: URL,
  base: { readonly desc: SiblingAppDescriptor; readonly target: URL; readonly route: SiblingProxyRoute; readonly body: Buffer },
  options: SiblingProxyOptions,
): ForwardSpec {
  return {
    ...base,
    search: url.search,
    method: (req.method ?? 'GET').toUpperCase(),
    reqHeaders: filterHeaders(req.headers, (k) => ALLOWED_FORWARD_REQ_HEADERS.has(k), {}),
    maxResponseBytes: options.maxResponseBytes ?? DEFAULT_MAX_RES_BYTES,
    timeoutMs: options.timeoutMs ?? DEFAULT_UPSTREAM_TIMEOUT_MS,
  };
}

/**
 * Proxies an HTTP request for /hub/<slug>/... to the configured loopback sibling UI.
 * Returns true if the URL matched /hub/<slug>..., or false if the caller should continue routing.
 */
export async function proxySiblingHttpRequest(
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  options: SiblingProxyOptions,
): Promise<boolean> {
  if (!url.pathname.startsWith(HUB_PREFIX)) return false;
  const route = parseHubProxyPath(url.pathname);
  if (route === null) { sendProxyJson(res, HTTP_BAD_REQUEST, 'Invalid sibling hub path or unknown module slug'); return true; }
  const resolved = resolveConfiguredTarget(options.dataDir, route.slug, res);
  if (resolved === null) return true;
  const body = await readBoundedRequestBody(req, options.maxRequestBytes ?? DEFAULT_MAX_REQ_BYTES);
  if (body === null) { sendProxyJson(res, HTTP_TOO_LARGE, 'Proxied request body exceeds size cap'); return true; }
  await forwardToUpstream(buildForwardSpec(req, url, { ...resolved, route, body }, options), res);
  return true;
}
