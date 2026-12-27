/**
 * Parse SimpleFIN `/accounts` JSON into integer-cent bank-feed rows.
 * Amounts must be decimal strings; JSON numbers are refused so no float touches money.
 */
import { fail } from '../../core/errors.ts';
import { parseMoney } from '../../core/money.ts';
import { isoDate } from '../../core/validate.ts';
import { assertSafeJsonObject } from '../../signing/helpers.ts';
import type { BankFeedTransaction } from '../bank-feed/types.ts';

const MAX_ACCOUNTS = 500;
const MAX_TRANSACTIONS = 50_000;

/** One SimpleFIN account snapshot after integer-cent normalization. */
export interface SimpleFinAccountSnapshot {
  readonly accountKey: string;
  readonly name: string;
  readonly currency: string;
  readonly balanceCents: bigint;
  readonly transactions: readonly BankFeedTransaction[];
}

/** Parsed SimpleFIN `/accounts` payload. */
export interface SimpleFinAccountsPayload {
  readonly errors: readonly string[];
  readonly accounts: readonly SimpleFinAccountSnapshot[];
}

function asRecord(value: unknown, label: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    fail('INVALID_INPUT', `SimpleFIN ${label} must be an object`);
  }
  return value as Record<string, unknown>;
}

function asString(value: unknown, label: string): string {
  if (typeof value !== 'string' || value.trim() === '') {
    fail('INVALID_INPUT', `SimpleFIN ${label} must be a non-empty string`);
  }
  return value;
}

function optionalString(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function parseAmountField(value: unknown, label: string): bigint {
  if (typeof value !== 'string') {
    fail('INVALID_INPUT', `SimpleFIN ${label} must be a decimal string, not a JSON number`);
  }
  return parseMoney(value);
}

function epochToIsoDate(value: unknown, label: string): string {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
    fail('INVALID_INPUT', `SimpleFIN ${label} must be a Unix epoch integer`);
  }
  const iso = new Date(value * 1000).toISOString().slice(0, 10);
  return isoDate(iso, label);
}

function payeeOf(tx: Record<string, unknown>): string {
  const payee = optionalString(tx['payee']).trim();
  if (payee !== '') return payee;
  const description = optionalString(tx['description']).trim();
  if (description !== '') return description;
  return optionalString(tx['memo']).trim() || 'SimpleFIN transaction';
}

function parseTransaction(accountKey: string, raw: unknown): BankFeedTransaction | null {
  const tx = asRecord(raw, 'transaction');
  if (tx['pending'] === true) return null;
  return {
    accountKey,
    postedDate: epochToIsoDate(tx['posted'], 'posted'),
    amountCents: parseAmountField(tx['amount'], 'amount'),
    payeeOrMemo: payeeOf(tx),
    externalId: asString(tx['id'], 'transaction id'),
    sourceKind: 'simplefin',
  };
}

function parseAccount(raw: unknown): SimpleFinAccountSnapshot {
  const acct = asRecord(raw, 'account');
  const accountKey = asString(acct['id'], 'account id');
  const txRaw = acct['transactions'];
  if (!Array.isArray(txRaw)) fail('INVALID_INPUT', 'SimpleFIN account transactions must be an array');
  if (txRaw.length > MAX_TRANSACTIONS) fail('INVALID_INPUT', 'SimpleFIN account exceeds the transaction cap');
  const transactions: BankFeedTransaction[] = [];
  for (const item of txRaw) {
    const parsed = parseTransaction(accountKey, item);
    if (parsed !== null && parsed.amountCents !== 0n) transactions.push(parsed);
  }
  return {
    accountKey,
    name: optionalString(acct['name']) || accountKey,
    currency: optionalString(acct['currency']) || 'USD',
    balanceCents: parseAmountField(acct['balance'], 'balance'),
    transactions,
  };
}

function parseErrors(value: unknown): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) fail('INVALID_INPUT', 'SimpleFIN errors must be an array');
  return value.map((item, i) => (typeof item === 'string' ? item : `error[${String(i)}]`));
}

/** Parses a SimpleFIN `/accounts` JSON body into integer-cent accounts and transactions. */
export function parseSimpleFinAccountsJson(text: string): SimpleFinAccountsPayload {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text) as unknown;
  } catch {
    fail('INVALID_INPUT', 'SimpleFIN accounts response is not valid JSON');
  }
  assertSafeJsonObject(parsed);
  const root = asRecord(parsed, 'accounts payload');
  const accountsRaw = root['accounts'];
  if (!Array.isArray(accountsRaw)) fail('INVALID_INPUT', 'SimpleFIN payload is missing accounts');
  if (accountsRaw.length > MAX_ACCOUNTS) fail('INVALID_INPUT', 'SimpleFIN payload exceeds the account cap');
  return {
    errors: parseErrors(root['errors']),
    accounts: accountsRaw.map(parseAccount),
  };
}

/** Flattens parsed SimpleFIN accounts into bank-feed transactions. */
export function flattenSimpleFinTransactions(payload: SimpleFinAccountsPayload): BankFeedTransaction[] {
  return payload.accounts.flatMap((acct) => [...acct.transactions]);
}
