/**
 * HTTP routes for offline TOTP enrollment, login recovery codes, and Partner local seat reset.
 */
import type { IncomingMessage, ServerResponse } from 'node:http';
import {
  beginTotpEnrollment,
  confirmTotpEnrollment,
  partnerResetSeat,
  verifyFirmSession,
} from '../firm-server/index.ts';
import { readJsonBody, sendJson } from './security.ts';
import type { UiWorkspaceSession } from './workspace-state.ts';

const HTTP_OK = 200;
const HTTP_BAD_REQUEST = 400;
const HTTP_UNAUTHORIZED = 401;

function strField(data: Record<string, unknown>, key: string): string {
  const v = data[key];
  return typeof v === 'string' ? v : '';
}

function boolField(data: Record<string, unknown>, key: string, fallback: boolean): boolean {
  const v = data[key];
  return typeof v === 'boolean' ? v : fallback;
}

function activeSeat(session: UiWorkspaceSession) {
  return session.activeFirmToken ? verifyFirmSession(session.dataDir, session.activeFirmToken) : null;
}

function handleTotpBegin(session: UiWorkspaceSession, res: ServerResponse): void {
  const actor = activeSeat(session);
  if (actor === null) {
    sendJson(res, HTTP_UNAUTHORIZED, { error: 'Sign in to turn on 2-step verification' });
    return;
  }
  try {
    sendJson(res, HTTP_OK, beginTotpEnrollment(session.dataDir, actor.seatId));
  } catch (err) {
    sendJson(res, HTTP_BAD_REQUEST, { error: (err as Error).message });
  }
}

async function handleTotpConfirm(session: UiWorkspaceSession, req: IncomingMessage, res: ServerResponse): Promise<void> {
  const actor = activeSeat(session);
  if (actor === null) {
    sendJson(res, HTTP_UNAUTHORIZED, { error: 'Sign in to confirm 2-step verification' });
    return;
  }
  const parsed = await readJsonBody(req);
  if (!parsed.ok) {
    sendJson(res, parsed.status, { error: parsed.error });
    return;
  }
  try {
    confirmTotpEnrollment(session.dataDir, actor.seatId, strField(parsed.data, 'code'));
    sendJson(res, HTTP_OK, { totpEnabled: true });
  } catch (err) {
    sendJson(res, HTTP_BAD_REQUEST, { error: (err as Error).message });
  }
}

async function handlePartnerReset(session: UiWorkspaceSession, req: IncomingMessage, res: ServerResponse): Promise<void> {
  const actor = activeSeat(session);
  if (actor === null) {
    sendJson(res, HTTP_UNAUTHORIZED, { error: 'Sign in as a Partner to reset a staff seat' });
    return;
  }
  const parsed = await readJsonBody(req);
  if (!parsed.ok) {
    sendJson(res, parsed.status, { error: parsed.error });
    return;
  }
  try {
    const result = partnerResetSeat(session.dataDir, {
      actorSeatId: actor.seatId,
      targetUsername: strField(parsed.data, 'username'),
      resetTotp: boolField(parsed.data, 'resetTotp', true),
      resetPassword: boolField(parsed.data, 'resetPassword', true),
    });
    sendJson(res, HTTP_OK, result);
  } catch (err) {
    sendJson(res, HTTP_BAD_REQUEST, { error: (err as Error).message });
  }
}

type RouteFn = (session: UiWorkspaceSession, req: IncomingMessage, res: ServerResponse) => void | Promise<void>;

const MFA_ROUTES: ReadonlyMap<string, RouteFn> = new Map<string, RouteFn>([
  ['POST /api/firm-server/totp/begin', (s, _q, r) => { handleTotpBegin(s, r); }],
  ['POST /api/firm-server/totp/confirm', handleTotpConfirm],
  ['POST /api/firm-server/partner-reset', handlePartnerReset],
]);

/** Handles offline TOTP and Partner reset API routes. */
export async function handleFirmMfaApiRoute(
  session: UiWorkspaceSession,
  req: IncomingMessage,
  res: ServerResponse,
  pathname: string,
): Promise<boolean> {
  const key = `${(req.method ?? 'GET').toUpperCase()} ${pathname}`;
  const handler = MFA_ROUTES.get(key);
  if (handler === undefined) return false;
  await handler(session, req, res);
  return true;
}
