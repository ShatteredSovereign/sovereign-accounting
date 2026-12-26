/**
 * Loopback HTTP API routes for Portable Ed25519 Preparer Cryptographic Sign-Off (/api/signing/*).
 */
import { createHash } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { join, resolve } from 'node:path';
import {
  VALID_MILESTONE_TYPES,
  appendSignOffRecord,
  generatePreparerKeyfile,
  loadPreparerKeyfile,
  loadSignOffLedger,
  registerPreparerKey,
  rotateLedgerPreparerKey,
  rotatePreparerKey,
  savePreparerKeyfile,
  saveSignOffLedger,
  verifySignOffChain,
  type MilestoneType,
} from '../signing/index.ts';
import { readJsonBody, sendJson } from './security.ts';
import type { UiWorkspaceSession } from './workspace-state.ts';

const HTTP_OK = 200;
const HTTP_BAD_REQUEST = 400;

function strField(data: Record<string, unknown>, key: string): string {
  const v = data[key];
  return typeof v === 'string' ? v.trim() : '';
}

function ledgerFilePath(dataDir: string): string {
  return join(resolve(dataDir), 'signoff-ledger.json');
}

function safeKeyFilePath(dataDir: string, preparerId: string, suffix = ''): string {
  const cleanId = preparerId.replace(/[^a-zA-Z0-9._-]/g, '_');
  const cleanSuffix = suffix.replace(/[^a-zA-Z0-9._-]/g, '_');
  return join(resolve(dataDir), 'keys', `${cleanId}${cleanSuffix}.key.json`);
}

function handleGetStatus(session: UiWorkspaceSession, res: ServerResponse): void {
  const path = ledgerFilePath(session.dataDir);
  const ledger = loadSignOffLedger(path);
  const verification = verifySignOffChain(ledger);
  sendJson(res, HTTP_OK, {
    ledgerPath: path,
    keys: ledger.keys,
    records: ledger.records,
    verification,
    milestones: [...VALID_MILESTONE_TYPES],
  });
}

async function handleKeygen(session: UiWorkspaceSession, req: IncomingMessage, res: ServerResponse): Promise<void> {
  const parsed = await readJsonBody(req);
  if (!parsed.ok) { sendJson(res, parsed.status, { error: parsed.error }); return; }
  try {
    const preparerId = strField(parsed.data, 'preparerId') || 'preparer';
    const preparerName = strField(parsed.data, 'preparerName') || preparerId;
    const passphrase = strField(parsed.data, 'passphrase');
    const ptin = strField(parsed.data, 'ptin');
    const generated = generatePreparerKeyfile({
      preparerId,
      preparerName,
      passphrase,
      ...(ptin ? { ptinOrLast4: ptin } : {}),
    });
    const keyfilePath = safeKeyFilePath(session.dataDir, preparerId);
    savePreparerKeyfile(keyfilePath, generated.keyfile);
    const lPath = ledgerFilePath(session.dataDir);
    const ledger = registerPreparerKey(loadSignOffLedger(lPath), generated.keyfile);
    saveSignOffLedger(lPath, ledger);
    sendJson(res, HTTP_OK, { keyfilePath, key: generated.summary, keyCount: ledger.keys.length });
  } catch (err) {
    sendJson(res, HTTP_BAD_REQUEST, { error: (err as Error).message });
  }
}

async function handleRotate(session: UiWorkspaceSession, req: IncomingMessage, res: ServerResponse): Promise<void> {
  const parsed = await readJsonBody(req);
  if (!parsed.ok) { sendJson(res, parsed.status, { error: parsed.error }); return; }
  try {
    const previousKeyId = strField(parsed.data, 'previousKeyId');
    const preparerId = strField(parsed.data, 'preparerId') || 'preparer';
    const preparerName = strField(parsed.data, 'preparerName') || preparerId;
    const newPassphrase = strField(parsed.data, 'newPassphrase');
    const reason = strField(parsed.data, 'reason') || 'key rotation';
    const prevKeyPath = strField(parsed.data, 'previousKeyfilePath');
    const prevPassphrase = strField(parsed.data, 'previousPassphrase');

    const rotated = rotatePreparerKey({
      previousKeyId,
      preparerId,
      preparerName,
      newPassphrase,
      ...(prevKeyPath ? { previousKeyfile: loadPreparerKeyfile(prevKeyPath), previousPassphrase: prevPassphrase } : {}),
    });
    const keyHex = rotated.keyfile.keyId.split(':').at(-1) ?? rotated.keyfile.keyId;
    const keyfilePath = safeKeyFilePath(session.dataDir, preparerId, `-${keyHex.slice(0, 8)}`);
    savePreparerKeyfile(keyfilePath, rotated.keyfile);
    const lPath = ledgerFilePath(session.dataDir);
    const ledger = rotateLedgerPreparerKey(loadSignOffLedger(lPath), {
      newKey: rotated.keyfile,
      reason,
    });
    saveSignOffLedger(lPath, ledger);
    sendJson(res, HTTP_OK, { keyfilePath, key: rotated.summary });
  } catch (err) {
    sendJson(res, HTTP_BAD_REQUEST, { error: (err as Error).message });
  }
}

function pickFirst(data: Record<string, unknown>, keys: readonly string[], fallback: string): string {
  for (const k of keys) {
    const v = strField(data, k);
    if (v.length > 0) return v;
  }
  return fallback;
}

function parseRecordInput(dataDir: string, data: Record<string, unknown>, milestoneType: MilestoneType) {
  const preparerId = pickFirst(data, ['preparerId'], 'preparer');
  const keyfilePath = pickFirst(data, ['keyfilePath'], safeKeyFilePath(dataDir, preparerId));
  const clientUuid = pickFirst(data, ['clientUuid', 'clientId'], 'default-client');
  const targetLabel = pickFirst(data, ['targetLabel'], 'Period Close');
  const defaultHash = createHash('sha256').update(`${clientUuid}:${targetLabel}`, 'utf8').digest('hex');
  const targetSha256 = pickFirst(data, ['targetSha256'], defaultHash);
  const note = pickFirst(data, ['note', 'statement'], `Approved ${milestoneType} for ${targetLabel}`);
  return { keyfilePath, passphrase: strField(data, 'passphrase'), milestoneType, clientUuid, targetSha256, note };
}

async function handleRecord(session: UiWorkspaceSession, req: IncomingMessage, res: ServerResponse): Promise<void> {
  const parsed = await readJsonBody(req);
  if (!parsed.ok) { sendJson(res, parsed.status, { error: parsed.error }); return; }
  const milestoneType = strField(parsed.data, 'milestoneType');
  if (!VALID_MILESTONE_TYPES.has(milestoneType)) {
    sendJson(res, HTTP_BAD_REQUEST, { error: `Invalid milestoneType: "${milestoneType}"` });
    return;
  }
  try {
    const input = parseRecordInput(session.dataDir, parsed.data, milestoneType as MilestoneType);
    const lPath = ledgerFilePath(session.dataDir);
    const result = appendSignOffRecord(loadSignOffLedger(lPath), { ...input, keyfile: loadPreparerKeyfile(input.keyfilePath) });
    saveSignOffLedger(lPath, result.ledger);
    sendJson(res, HTTP_OK, { record: result.record, recordCount: result.ledger.records.length });
  } catch (err) {
    sendJson(res, HTTP_BAD_REQUEST, { error: (err as Error).message });
  }
}

function handleVerify(session: UiWorkspaceSession, res: ServerResponse): void {
  const ledger = loadSignOffLedger(ledgerFilePath(session.dataDir));
  sendJson(res, HTTP_OK, { verification: verifySignOffChain(ledger) });
}

type RouteFn = (session: UiWorkspaceSession, req: IncomingMessage, res: ServerResponse) => void | Promise<void>;

const ROUTES: ReadonlyMap<string, RouteFn> = new Map<string, RouteFn>([
  ['GET /api/signing/status', (s, _q, r) => { handleGetStatus(s, r); }],
  ['POST /api/signing/keygen', handleKeygen],
  ['POST /api/signing/rotate', handleRotate],
  ['POST /api/signing/record', handleRecord],
  ['GET /api/signing/verify', (s, _q, r) => { handleVerify(s, r); }],
  ['POST /api/signing/verify', (s, _q, r) => { handleVerify(s, r); }],
]);

/** Dispatches `/api/signing/*` routes; returns true if handled. */
export async function handleSigningApiRoute(
  session: UiWorkspaceSession,
  req: IncomingMessage,
  res: ServerResponse,
  pathname: string,
): Promise<boolean> {
  const handler = ROUTES.get(`${req.method ?? 'GET'} ${pathname}`);
  if (handler === undefined) return false;
  await handler(session, req, res);
  return true;
}
