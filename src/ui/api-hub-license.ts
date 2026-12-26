/**
 * Local API routes for the Sibling UI Hub (/api/hub/siblings) and the Paid License /
 * EULA / B2B Indemnity Checkout & Offline Ed25519 Activation flow (/api/license/*).
 */
import type { IncomingMessage, ServerResponse } from 'node:http';
import {
  activateLicenseKey,
  buildPaidCheckoutIntent,
  checkTermsStatus,
  clearLicenseActivation,
  getActiveLicenseStatus,
  isLicenseBillingCycle,
  isLicenseScaleTier,
  type CheckoutAction,
} from '../compliance/index.ts';
import {
  isSiblingAppSlug,
  listSiblingHubEntries,
  removeSiblingEndpoint,
  saveSiblingEndpoint,
} from '../modules/index.ts';
import { buildBillingLinks } from '../support/billing-links.ts';
import { readJsonBody, sendJson } from './security.ts';
import type { UiWorkspaceSession } from './workspace-state.ts';

const HTTP_OK = 200;
const HTTP_BAD_REQUEST = 400;
const HTTP_PRECONDITION = 412;
const APP_SLUG = 'sovereign-accounting';

function strField(data: Record<string, unknown>, key: string): string {
  const val = data[key];
  return typeof val === 'string' ? val : '';
}

function strArrayField(data: Record<string, unknown>, key: string): readonly string[] | undefined {
  const val = data[key];
  if (!Array.isArray(val)) return undefined;
  return val.filter((item): item is string => typeof item === 'string');
}

async function handleListSiblings(
  session: UiWorkspaceSession,
  searchParams: URLSearchParams,
  res: ServerResponse,
): Promise<void> {
  const probe = searchParams.get('probe') === '1';
  const siblings = await listSiblingHubEntries(session.dataDir, { probe });
  sendJson(res, HTTP_OK, { siblings });
}

async function handleSaveSibling(
  session: UiWorkspaceSession,
  req: IncomingMessage,
  res: ServerResponse,
): Promise<void> {
  const parsed = await readJsonBody(req);
  if (!parsed.ok) { sendJson(res, parsed.status, { error: parsed.error }); return; }
  const slug = strField(parsed.data, 'slug');
  if (!isSiblingAppSlug(slug)) {
    sendJson(res, HTTP_BAD_REQUEST, { error: 'Valid sibling app slug is required' });
    return;
  }
  const url = strField(parsed.data, 'url').trim();
  try {
    const state = url === '' ? removeSiblingEndpoint(session.dataDir, slug) : saveSiblingEndpoint(session.dataDir, slug, url);
    const siblings = await listSiblingHubEntries(session.dataDir);
    sendJson(res, HTTP_OK, { state, siblings });
  } catch (err) {
    sendJson(res, HTTP_BAD_REQUEST, { error: (err as Error).message });
  }
}

function handleLicenseStatus(session: UiWorkspaceSession, res: ServerResponse): void {
  const terms = checkTermsStatus(session.dataDir);
  const license = session.licensePublicKey === null
    ? getActiveLicenseStatus(session.dataDir, '')
    : getActiveLicenseStatus(session.dataDir, session.licensePublicKey);
  sendJson(res, HTTP_OK, {
    license,
    terms,
    billingLinks: buildBillingLinks(APP_SLUG),
    telemetrySent: false,
  });
}

function parseCheckoutBody(data: Record<string, unknown>): { readonly scale: 'personal' | 'business' | 'practice' | 'firm'; readonly billingCycle: 'upfront' | 'annual' | 'monthly'; readonly action: CheckoutAction; readonly modules?: readonly string[] } | null {
  const scale = strField(data, 'scale') || 'practice';
  const billingCycle = strField(data, 'billingCycle') || 'upfront';
  if (!isLicenseScaleTier(scale) || !isLicenseBillingCycle(billingCycle)) return null;
  const action: CheckoutAction = strField(data, 'action') === 'upgrade' ? 'upgrade' : 'checkout';
  const modules = strArrayField(data, 'modules');
  return modules === undefined ? { scale, billingCycle, action } : { scale, billingCycle, action, modules };
}

async function handleCheckoutIntent(
  session: UiWorkspaceSession,
  req: IncomingMessage,
  res: ServerResponse,
): Promise<void> {
  const parsed = await readJsonBody(req);
  if (!parsed.ok) { sendJson(res, parsed.status, { error: parsed.error }); return; }
  const input = parseCheckoutBody(parsed.data);
  if (input === null) { sendJson(res, HTTP_BAD_REQUEST, { error: 'Invalid scale tier or billing cycle' }); return; }
  const result = buildPaidCheckoutIntent(session.dataDir, { appSlug: APP_SLUG, ...input });
  if (!result.ok) {
    const status = result.reason === 'INVALID_INPUT' ? HTTP_BAD_REQUEST : HTTP_PRECONDITION;
    sendJson(res, status, { error: result.error, reason: result.reason });
    return;
  }
  sendJson(res, HTTP_OK, result);
}

async function handleActivateLicense(
  session: UiWorkspaceSession,
  req: IncomingMessage,
  res: ServerResponse,
): Promise<void> {
  const parsed = await readJsonBody(req);
  if (!parsed.ok) { sendJson(res, parsed.status, { error: parsed.error }); return; }
  const licenseKey = strField(parsed.data, 'licenseKey');
  const publicKey = strField(parsed.data, 'publicKey') || session.licensePublicKey || '';
  if (publicKey.trim() === '') {
    sendJson(res, HTTP_BAD_REQUEST, { error: 'Ed25519 license verification public key is required' });
    return;
  }
  try {
    const record = activateLicenseKey(session.dataDir, licenseKey, publicKey);
    const status = getActiveLicenseStatus(session.dataDir, publicKey);
    sendJson(res, HTTP_OK, { activated: true, record, status });
  } catch (err) {
    sendJson(res, HTTP_BAD_REQUEST, { error: (err as Error).message });
  }
}

function handleDeactivateLicense(session: UiWorkspaceSession, res: ServerResponse): void {
  const status = clearLicenseActivation(session.dataDir);
  sendJson(res, HTTP_OK, { deactivated: true, status });
}

type HubLicenseHandler = (
  session: UiWorkspaceSession,
  req: IncomingMessage,
  res: ServerResponse,
  searchParams: URLSearchParams,
) => void | Promise<void>;

const HUB_LICENSE_ROUTES: ReadonlyMap<string, HubLicenseHandler> = new Map<string, HubLicenseHandler>([
  ['GET /api/hub/siblings', (s, _q, r, sp) => handleListSiblings(s, sp, r)],
  ['POST /api/hub/siblings', (s, q, r) => handleSaveSibling(s, q, r)],
  ['GET /api/license/status', (s, _q, r) => { handleLicenseStatus(s, r); }],
  ['POST /api/license/checkout-intent', (s, q, r) => handleCheckoutIntent(s, q, r)],
  ['POST /api/license/activate', (s, q, r) => handleActivateLicense(s, q, r)],
  ['POST /api/license/deactivate', (s, _q, r) => { handleDeactivateLicense(s, r); }],
]);

/** Dispatches /api/hub/* and /api/license/* routes. Returns true when handled. */
export async function handleHubAndLicenseApiRoute(
  session: UiWorkspaceSession,
  req: IncomingMessage,
  res: ServerResponse,
  opts: { readonly pathname: string; readonly searchParams: URLSearchParams },
): Promise<boolean> {
  const key = `${(req.method ?? 'GET').toUpperCase()} ${opts.pathname}`;
  const handler = HUB_LICENSE_ROUTES.get(key);
  if (handler === undefined) return false;
  await handler(session, req, res, opts.searchParams);
  return true;
}
