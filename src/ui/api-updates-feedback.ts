/**
 * HTTP handlers for manual Check for Updates, installer apply, and Send to Support.
 * Outbound network calls happen only when the user clicks those buttons.
 */
import type { IncomingMessage, ServerResponse } from 'node:http';
import {
  checkTermsStatus,
  recordTermsAcceptance,
} from '../compliance/index.ts';
import { readInstalledRelease } from '../support/installed-release.ts';
import { previewFeedback, submitFeedback } from './feedback-delivery.ts';
import { readJsonBody, sendJson } from './security.ts';
import { applyAppUpdate } from './updates-apply.ts';
import { checkForAppUpdate } from './updates-check.ts';
import type { UiWorkspaceSession } from './workspace-state.ts';

const HTTP_OK = 200;
const HTTP_BAD_REQUEST = 400;

function strField(data: Record<string, unknown>, key: string): string {
  const v = data[key];
  return typeof v === 'string' ? v : '';
}

async function handleAcceptTerms(session: UiWorkspaceSession, req: IncomingMessage, res: ServerResponse): Promise<void> {
  const parsed = await readJsonBody(req);
  if (!parsed.ok) { sendJson(res, parsed.status, { error: parsed.error }); return; }
  if (parsed.data['accepted'] !== true) {
    sendJson(res, HTTP_BAD_REQUEST, { error: 'You must check the Terms acceptance box before continuing' });
    return;
  }
  try {
    const record = recordTermsAcceptance(session.dataDir, {
      acceptedBy: strField(parsed.data, 'acceptedBy') || 'Local User',
      firmName: strField(parsed.data, 'firmName'),
      appVersion: readInstalledRelease({ env: session.runtimeEnv }).version,
    });
    sendJson(res, HTTP_OK, { record, status: checkTermsStatus(session.dataDir) });
  } catch (err) {
    sendJson(res, HTTP_BAD_REQUEST, { error: (err as Error).message });
  }
}

async function handleManualUpdateCheck(session: UiWorkspaceSession, res: ServerResponse): Promise<void> {
  sendJson(res, HTTP_OK, await checkForAppUpdate({ env: session.runtimeEnv }));
}

async function handleUpdateApply(session: UiWorkspaceSession, req: IncomingMessage, res: ServerResponse): Promise<void> {
  const parsed = await readJsonBody(req);
  if (!parsed.ok) { sendJson(res, parsed.status, { error: parsed.error }); return; }
  const downloadUrl = strField(parsed.data, 'downloadUrl');
  const sha256 = strField(parsed.data, 'sha256');
  const result = await applyAppUpdate({
    env: session.runtimeEnv,
    platform: session.runtimePlatform,
    ...(downloadUrl === '' ? {} : { downloadUrl }),
    ...(sha256 === '' ? {} : { sha256 }),
    silent: parsed.data['silent'] === true,
    dryRun: parsed.data['dryRun'] === true,
  });
  sendJson(res, result.ok ? HTTP_OK : HTTP_BAD_REQUEST, result);
}

async function handleFeedbackPreview(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const parsed = await readJsonBody(req);
  if (!parsed.ok) { sendJson(res, parsed.status, { error: parsed.error }); return; }
  sendJson(res, HTTP_OK, previewFeedback({
    kind: strField(parsed.data, 'kind') || 'general',
    title: strField(parsed.data, 'title'),
    description: strField(parsed.data, 'description'),
  }));
}

async function handleFeedbackSubmit(session: UiWorkspaceSession, req: IncomingMessage, res: ServerResponse): Promise<void> {
  const parsed = await readJsonBody(req);
  if (!parsed.ok) { sendJson(res, parsed.status, { error: parsed.error }); return; }
  const title = strField(parsed.data, 'title').trim();
  if (title === '') {
    sendJson(res, HTTP_BAD_REQUEST, { delivered: false, error: 'A short title is required', telemetrySent: false });
    return;
  }
  const result = await submitFeedback({
    kind: strField(parsed.data, 'kind') || 'general',
    title,
    description: strField(parsed.data, 'description'),
    replyEmail: strField(parsed.data, 'replyEmail') || strField(parsed.data, 'email'),
  }, {
    env: session.runtimeEnv,
    platform: session.runtimePlatform,
    nodeVersion: session.runtimeNodeVersion,
  });
  sendJson(res, HTTP_OK, result);
}

type RouteFn = (session: UiWorkspaceSession, req: IncomingMessage, res: ServerResponse) => void | Promise<void>;

const UPDATE_FEEDBACK_ROUTES: ReadonlyMap<string, RouteFn> = new Map<string, RouteFn>([
  ['POST /api/terms/accept', handleAcceptTerms],
  ['POST /api/updates/check', (s, _q, r) => handleManualUpdateCheck(s, r)],
  ['POST /api/updates/apply', (s, q, r) => handleUpdateApply(s, q, r)],
  ['POST /api/feedback/preview', (_s, q, r) => handleFeedbackPreview(q, r)],
  ['POST /api/feedback/submit', (s, q, r) => handleFeedbackSubmit(s, q, r)],
]);

/** Handles terms acceptance plus update and feedback routes. Returns true if handled. */
export async function handleUpdatesFeedbackApiRoute(
  session: UiWorkspaceSession,
  req: IncomingMessage,
  res: ServerResponse,
  pathname: string,
): Promise<boolean> {
  const key = `${(req.method ?? 'GET').toUpperCase()} ${pathname}`;
  const handler = UPDATE_FEEDBACK_ROUTES.get(key);
  if (handler === undefined) return false;
  await handler(session, req, res);
  return true;
}
