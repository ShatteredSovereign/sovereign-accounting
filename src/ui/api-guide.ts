/** HTTP handlers for the Home feature guide and Assistant chat auto-check. */
import type { IncomingMessage, ServerResponse } from 'node:http';
import { runDeterministicToolChat } from '../suite/ai-settings.ts';
import { loadFeatureGuideState, markFeatureGuideFlag } from './feature-guide.ts';
import { readJsonBody, sendJson } from './security.ts';
import type { UiWorkspaceSession } from './workspace-state.ts';

const HTTP_OK = 200;

function strField(data: Record<string, unknown>, key: string): string {
  const v = data[key];
  return typeof v === 'string' ? v : '';
}

/** Handles GET/POST `/api/guide`. Returns true when the route matches. */
export async function handleGuideApiRoute(
  session: UiWorkspaceSession,
  req: IncomingMessage,
  res: ServerResponse,
  pathname: string,
): Promise<boolean> {
  const method = (req.method ?? 'GET').toUpperCase();
  if (pathname !== '/api/guide') return false;
  if (method === 'GET') {
    sendJson(res, HTTP_OK, { ok: true, guide: loadFeatureGuideState(session.dataDir) });
    return true;
  }
  if (method !== 'POST') return false;
  const parsed = await readJsonBody(req);
  if (!parsed.ok) { sendJson(res, parsed.status, { error: parsed.error }); return true; }
  const dismissed = parsed.data['dismissed'] === true;
  const guide = markFeatureGuideFlag(session.dataDir, 'dismissed', dismissed);
  sendJson(res, HTTP_OK, { ok: true, guide });
  return true;
}

/** Handles POST `/api/ai/chat` and marks the Assistant guide step done. */
export async function handleAssistantChatRoute(
  session: UiWorkspaceSession,
  req: IncomingMessage,
  res: ServerResponse,
  pathname: string,
): Promise<boolean> {
  if (pathname !== '/api/ai/chat' || (req.method ?? 'GET').toUpperCase() !== 'POST') return false;
  const parsed = await readJsonBody(req);
  if (!parsed.ok) { sendJson(res, parsed.status, { error: parsed.error }); return true; }
  const reply = runDeterministicToolChat(strField(parsed.data, 'prompt'), {
    dataDir: session.dataDir,
    activeBooksPath: session.activeBooksPath,
  });
  markFeatureGuideFlag(session.dataDir, 'askedAssistant', true);
  sendJson(res, HTTP_OK, reply);
  return true;
}
