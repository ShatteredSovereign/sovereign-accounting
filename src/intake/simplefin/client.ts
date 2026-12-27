/**
 * SimpleFIN Bridge BYO-Token client: claim a Setup Token, then fetch /accounts.
 * User-initiated only. Zero Infinite Systems backend and zero telemetry.
 */
import { fail } from '../../core/errors.ts';
import { basicAuthHeader, simpleFinRequest } from '../bank-feed/http.ts';
import { safeBankFeedErrorMessage, stripUrlCredentials } from '../bank-feed/redact.ts';
import { assertSafeSimpleFinUrl } from '../bank-feed/ssrf.ts';
import type { BankFeedTransaction, SimpleFinNetworkPolicy } from '../bank-feed/types.ts';
import { flattenSimpleFinTransactions, parseSimpleFinAccountsJson, type SimpleFinAccountsPayload } from './parse.ts';
import { decodeSimpleFinSetupToken } from './token.ts';
import { loadSimpleFinAccessUrl, saveSimpleFinAccessUrl } from './store.ts';

const TEXT_DECODER = new TextDecoder('utf-8', { fatal: false });
const HTTP_OK_MIN = 200;
const HTTP_OK_MAX_EXCLUSIVE = 300;

function assertHttpOk(status: number, action: string): void {
  if (status >= HTTP_OK_MIN && status < HTTP_OK_MAX_EXCLUSIVE) return;
  fail('IO', `SimpleFIN ${action} failed with HTTP ${String(status)}`);
}

function accessRequestUrl(accessUrl: URL, startEpoch: number, endEpoch: number): string {
  const base = stripUrlCredentials(accessUrl.toString()).replace(/\/$/, '');
  const url = new URL(`${base}/accounts`);
  url.searchParams.set('start-date', String(startEpoch));
  url.searchParams.set('end-date', String(endEpoch));
  return url.toString();
}

function authHeaders(accessUrl: URL): Record<string, string> {
  if (accessUrl.username === '' && accessUrl.password === '') return { Accept: 'application/json' };
  return {
    Accept: 'application/json',
    Authorization: basicAuthHeader(decodeURIComponent(accessUrl.username), decodeURIComponent(accessUrl.password)),
  };
}

/** Claims a Setup Token and persists the Access URL encrypted beside the books. */
export async function claimSimpleFinSetupToken(
  booksPath: string,
  setupToken: string,
  policy: SimpleFinNetworkPolicy = {},
): Promise<{ readonly claimed: true; readonly claimedAt: string }> {
  const claimUrl = await decodeSimpleFinSetupToken(setupToken, policy);
  const response = await simpleFinRequest(
    { url: claimUrl, method: 'POST', headers: { Accept: 'text/plain' } },
    policy,
  );
  assertHttpOk(response.status, 'claim');
  const accessUrl = TEXT_DECODER.decode(response.body).trim();
  if (accessUrl === '') fail('INVALID_INPUT', 'SimpleFIN claim returned an empty Access URL');
  try {
    return await saveSimpleFinAccessUrl(booksPath, accessUrl, policy);
  } catch (err) {
    fail('INVALID_INPUT', `SimpleFIN claim returned an unusable Access URL: ${safeBankFeedErrorMessage(err)}`);
  }
}

/** Fetches and parses SimpleFIN accounts for an epoch window. */
export async function fetchSimpleFinAccounts(
  accessUrlRaw: string,
  window: { readonly startEpoch: number; readonly endEpoch: number },
  policy: SimpleFinNetworkPolicy = {},
): Promise<SimpleFinAccountsPayload> {
  const accessUrl = await assertSafeSimpleFinUrl(accessUrlRaw, policy, 'access');
  const response = await simpleFinRequest(
    {
      url: accessRequestUrl(accessUrl, window.startEpoch, window.endEpoch),
      method: 'GET',
      headers: authHeaders(accessUrl),
    },
    policy,
  );
  assertHttpOk(response.status, 'accounts');
  const payload = parseSimpleFinAccountsJson(TEXT_DECODER.decode(response.body));
  if (payload.errors.length > 0) {
    fail('IO', 'SimpleFIN accounts response reported an error');
  }
  return payload;
}

/** Loads the stored Access URL and returns normalized SimpleFIN transactions. */
export async function syncSimpleFinTransactions(
  booksPath: string,
  window: { readonly startEpoch: number; readonly endEpoch: number },
  policy: SimpleFinNetworkPolicy = {},
): Promise<{ readonly payload: SimpleFinAccountsPayload; readonly transactions: readonly BankFeedTransaction[] }> {
  const accessUrl = await loadSimpleFinAccessUrl(booksPath, policy);
  const payload = await fetchSimpleFinAccounts(accessUrl, window, policy);
  return { payload, transactions: flattenSimpleFinTransactions(payload) };
}
