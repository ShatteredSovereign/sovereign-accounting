/**
 * Shared bank-feed types for SimpleFIN sync and OFX/QFX/QBO/CSV statement intake.
 * Amounts are always integer cents (bigint). batchId is the audit handle for a single intake run.
 */

/** Origin of a normalized bank-feed row. Used for cross-format fallback matching. */
export type BankFeedSourceKind = 'simplefin' | 'ofx' | 'qfx' | 'qbo' | 'csv';

/** One normalized bank transaction ready for hash-dedupe and proposal. */
export interface BankFeedTransaction {
  readonly accountKey: string;
  readonly postedDate: string;
  readonly amountCents: bigint;
  readonly payeeOrMemo: string;
  readonly externalId: string;
  readonly sourceKind: BankFeedSourceKind;
}

/** Result of an idempotent bank-feed import or SimpleFIN sync. */
export interface BankFeedImportResult {
  readonly importedCount: number;
  readonly skippedDuplicateCount: number;
  readonly batchId: string;
  readonly proposalIds: readonly number[];
}

/** Injectable HTTP response used by the SimpleFIN client (real fetch or a test double). */
export interface BankFeedHttpResponse {
  readonly status: number;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: Uint8Array;
}

/** Injectable HTTP request issued by the SimpleFIN client. */
export interface BankFeedHttpRequest {
  readonly url: string;
  readonly method: 'GET' | 'POST';
  readonly headers: Readonly<Record<string, string>>;
  readonly signal: AbortSignal;
}

/** Transport seam so unit tests never need the public SimpleFIN Bridge. */
export type BankFeedHttpTransport = (request: BankFeedHttpRequest) => Promise<BankFeedHttpResponse>;

/** Network policy for SimpleFIN claim and sync. Loopback is off unless a test fixture opts in. */
export interface SimpleFinNetworkPolicy {
  readonly allowLoopbackForTests?: boolean;
  readonly timeoutMs?: number;
  readonly maxResponseBytes?: number;
  readonly transport?: BankFeedHttpTransport;
  readonly resolveDns?: boolean;
}
