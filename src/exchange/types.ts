/**
 * Sovereign Portable Exchange v1.0: canonical, additive-only envelope types for version-invariant
 * client-to-CPA handoffs.
 *
 * Invariant: `schemaMajor` stays 1 for every v1.x release forever. `schemaMinor` only grows and
 * only ever adds optional fields, so a reader accepts any `schemaMinor` with `schemaMajor === 1`.
 * Money travels as canonical decimal strings of integer cents (never JSON numbers or floats).
 */

/** Literal format tag every exchange file carries. */
export const EXCHANGE_FORMAT = 'sovereign-portable-exchange';
/** The only major schema version this reader family understands. */
export const EXCHANGE_SCHEMA_MAJOR = 1;
/** Minor schema version this build writes for client handoffs. */
export const EXCHANGE_SCHEMA_MINOR = 0;
/** Producer application name written when the caller does not supply one. */
export const EXCHANGE_PRODUCER_APP = 'sovereign-accounting';

/** What an exchange file carries: the client's books going to the CPA, or the CPA's AJEs coming back. */
export type ExchangeKind = 'client-books-handoff' | 'cpa-aje-return';
/** Account classes: asset, liability, equity, revenue, expense. */
export type ExchangeAccountClass = 'A' | 'L' | 'E' | 'R' | 'X';
/** Normal balance side of an account. */
export type ExchangeNormalSide = 'D' | 'C';

/** Any JSON value, used for preserved unknown additive fields and extensions. */
export type ExchangeJson = null | boolean | number | string | ExchangeJson[] | { [key: string]: ExchangeJson };

/** Unknown additive fields kept verbatim so an older reader can round-trip a newer writer's data. */
export type ExchangeUnknownFields = Readonly<Record<string, ExchangeJson>>;

/** One account in the chart of accounts. */
export interface ExchangeAccount {
  readonly number: string;
  readonly name: string;
  readonly class: ExchangeAccountClass;
  readonly normal: ExchangeNormalSide;
}

/** One journal line. `amountCents` is a signed integer-cent string: positive debit, negative credit. */
export interface ExchangeLine {
  readonly account: string;
  readonly amountCents: string;
  readonly memo?: string;
}

/** One balanced journal entry (its lines sum to exactly zero cents). */
export interface ExchangeJournalEntry {
  readonly id: string;
  readonly date: string;
  readonly memo: string;
  readonly kind: 'book' | 'adjusting' | 'reversing' | 'opening';
  /** `'cpa-aje'` marks an adjusting entry written by the CPA. */
  readonly source: string;
  readonly lines: readonly ExchangeLine[];
}

/** One trial balance row; `balanceCents` is debit-positive and equals debit minus credit. */
export interface ExchangeTrialBalanceRow {
  readonly account: string;
  readonly debitCents: string;
  readonly creditCents: string;
  readonly balanceCents: string;
}

/** Trial balance snapshot; totals must tie to the journal entries in the same file. */
export interface ExchangeTrialBalance {
  readonly asOf: string | null;
  readonly rows: readonly ExchangeTrialBalanceRow[];
  readonly totalDebitCents: string;
  readonly totalCreditCents: string;
}

/** Prior-Year Hard Lock: entries dated on or before `lockedThroughDate` are closed. */
export interface PriorYearLock {
  readonly lockedThroughDate: string;
  readonly lockedBy: string;
  readonly reason: string;
}

/** Canonical v1.0 core payload shared by both exchange kinds. */
export interface ExchangeCore {
  readonly accounts: readonly ExchangeAccount[];
  readonly journalEntries: readonly ExchangeJournalEntry[];
  readonly trialBalance: ExchangeTrialBalance;
  readonly priorYearLock?: PriorYearLock;
}

/** The portable exchange envelope. */
export interface SovereignExchangeEnvelope {
  readonly format: typeof EXCHANGE_FORMAT;
  readonly schemaMajor: 1;
  readonly schemaMinor: number;
  readonly producerApp: string;
  readonly producerVersion: string;
  readonly kind: ExchangeKind;
  readonly exportedAt: string;
  readonly fiscalYear: number;
  readonly entityName: string;
  readonly currency: 'USD';
  /** Lowercase hex SHA-256 over the canonical JSON of the envelope without this field. */
  readonly integritySha256: string;
  readonly core: ExchangeCore;
  readonly extensions?: Readonly<Record<string, ExchangeJson>>;
}

/** Input account; `normal` defaults from `class` (A/X debit, others credit). */
export interface ExchangeAccountInput {
  readonly number: string;
  readonly name: string;
  readonly class: ExchangeAccountClass;
  readonly normal?: ExchangeNormalSide;
}

/** Input line; cents may be bigint or a canonical integer string. */
export interface ExchangeLineInput {
  readonly account: string;
  readonly amountCents: bigint | string;
  readonly memo?: string;
}

/** Input journal entry. `id` defaults to a deterministic content-derived id when omitted. */
export interface ExchangeJournalEntryInput {
  readonly id?: string;
  readonly date: string;
  readonly memo: string;
  readonly kind?: ExchangeJournalEntry['kind'];
  readonly source?: string;
  readonly lines: readonly ExchangeLineInput[];
}

/** Header fields shared by both export functions. */
export interface ExchangeHeaderInput {
  readonly producerApp?: string;
  readonly producerVersion: string;
  readonly exportedAt: string;
  readonly fiscalYear: number;
  readonly entityName: string;
  readonly extensions?: Readonly<Record<string, ExchangeJson>>;
}

/** Input to `exportClientBooksHandoff`. */
export interface ClientBooksHandoffInput extends ExchangeHeaderInput {
  readonly accounts: readonly ExchangeAccountInput[];
  readonly journalEntries: readonly ExchangeJournalEntryInput[];
  readonly priorYearLock?: PriorYearLock;
  /** Minor version to stamp; defaults to 0. Readers accept any minor. */
  readonly schemaMinor?: number;
}

/** Input to `exportCpaAjeReturn`. */
export interface CpaAjeReturnInput extends ExchangeHeaderInput {
  readonly accounts: readonly ExchangeAccountInput[];
  readonly adjustingEntries: readonly ExchangeJournalEntryInput[];
  readonly priorYearLock?: PriorYearLock;
}

/** Options for `importClientBooksHandoff`. */
export interface ImportHandoffOptions {
  /** Accounts the receiving books already have; unknown accounts in the file produce warnings. */
  readonly knownAccounts?: readonly string[];
}

/** Options for `importCpaAjeReturn`. */
export interface ImportAjeOptions {
  /** AJEs the client already imported earlier; identical re-imports are skipped idempotently. */
  readonly existingAjes?: readonly ExchangeJournalEntry[];
  /** The client's current Prior-Year Hard Lock, if any. Locks never move backwards. */
  readonly currentPriorYearLock?: PriorYearLock | null;
  /** Apply the CPA's lock (default true). */
  readonly applyPriorYearLock?: boolean;
  /** The client's own journal entries, used to compute the resulting combined trial balance. */
  readonly clientJournalEntries?: readonly ExchangeJournalEntry[];
}

/** Result of importing a client books handoff. */
export interface ImportedHandoff {
  readonly envelope: SovereignExchangeEnvelope;
  readonly accounts: readonly ExchangeAccount[];
  readonly journalEntries: readonly ExchangeJournalEntry[];
  readonly trialBalance: ExchangeTrialBalance;
  readonly priorYearLock: PriorYearLock | null;
  readonly compatibilityWarnings: readonly string[];
  /** Unknown additive fields and extensions, preserved verbatim for re-export. */
  readonly preserved: Readonly<Record<string, ExchangeJson>>;
}

/** Result of importing a CPA AJE return on the client. */
export interface ImportedAjeReturn {
  readonly envelope: SovereignExchangeEnvelope;
  /** AJEs to add (duplicates already present are excluded). */
  readonly acceptedAjes: readonly ExchangeJournalEntry[];
  /** Ids skipped because an identical AJE was already imported. */
  readonly skippedDuplicateIds: readonly string[];
  readonly priorYearLock: PriorYearLock | null;
  readonly priorYearLockApplied: boolean;
  /** Combined trial balance of client entries plus all AJEs (existing and newly accepted). */
  readonly resultingTrialBalance: ExchangeTrialBalance;
  readonly compatibilityWarnings: readonly string[];
}
