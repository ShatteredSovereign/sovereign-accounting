/**
 * Public domain interfaces for the sovereign-accounting Books ledger API.
 */
import type { Json } from './canonical.ts';
import type { AccountClass, ActorKind, EntryContent, EntryKind, NormalSide, Provenance, SignRole } from './events.ts';

/** A person, agent or code identity registered in the books. hasKey is true when a public key was registered, in which case its sign-offs must carry a valid signature. */
export interface Actor { readonly id: number; readonly handle: string; readonly kind: ActorKind; readonly displayName: string; readonly hasKey: boolean }
/** An account in the chart of accounts. normal is the side that increases it: debit (D) for assets and expenses, credit (C) for liabilities, equity and revenue unless overridden. */
export interface Account { readonly id: number; readonly number: string; readonly name: string; readonly class: AccountClass; readonly normal: NormalSide }
/** A source document stored read-only in the content-addressed sources folder. displayNo is its S-0001 style number, sha256 is the hash of the exact stored bytes, and storedPath is relative to the books folder. */
export interface SourceDoc {
  readonly id: number; readonly displayNo: string; readonly sha256: string; readonly bytes: number; readonly mediaType: string;
  readonly originalName: string; readonly storedPath: string; readonly provenance: Provenance; readonly receivedAt: string; readonly receivedBy: string;
}
/** What a caller submits to propose an entry: a date (YYYY-MM-DD), a memo, balanced lines in bigint cents (positive debit, negative credit) and at least one citation of a source document. */
export interface EntryDraft {
  readonly date: string;
  readonly memo: string;
  readonly kind?: EntryKind;
  readonly reversesEntry?: number;
  readonly lines: readonly { readonly account: string; readonly amountCents: bigint; readonly memo?: string }[];
  readonly cites: readonly { readonly source: string; readonly page?: number; readonly line?: number; readonly quote?: string }[];
  /** When true, post stages a reversing proposal on `reverseDate` (default: first day of the next month). */
  readonly autoReverse?: boolean;
  readonly reverseDate?: string;
  /** Required in strict close-guardrail mode when the entry date crosses a month or year boundary. */
  readonly confirmBackdate?: boolean;
  /** When true, an entry may omit citations and is tagged for the CPA PBC queue. */
  readonly missingSupport?: boolean;
  readonly audit?: {
    readonly seatId?: string;
    readonly actorRole?: string;
    readonly permissionTier?: string;
    readonly authorizedBySeatId?: string;
    readonly authScope?: string;
    readonly clientId?: string;
    readonly engagementId?: string;
    readonly ownerSeatId?: string;
    readonly billableFlag?: boolean;
    readonly originModule?: string;
    readonly sourceDocHash?: string;
    readonly importBatchId?: string;
    readonly linkedRecordIds?: readonly string[];
    readonly supersedesId?: string;
    readonly milestoneSnapshotId?: string;
  };
}
/** A proposed entry as stored. contentHash is the hash of the exact content a person signs; postedAs is the journal entry number once posted, otherwise null. */
export interface Proposal {
  readonly id: number;
  readonly entry: EntryContent;
  readonly contentHash: string;
  readonly proposedBy: string;
  readonly postedAs: number | null;
  readonly packetId?: string;
  readonly dateWarnings?: readonly { readonly code: string; readonly message: string }[];
}
/** A sign-off on a subject (proposal:N or tb:DATE). contentHash binds it to the content that was signed and headHash to the chain head at signing time; signed is true when it carries a cryptographic signature. */
export interface Signoff { readonly id: number; readonly subject: string; readonly role: SignRole; readonly signer: string; readonly contentHash: string; readonly headHash: string; readonly signed: boolean }
/** What an extractor read from a source document, and the proposals it produced. */
export interface Extraction {
  readonly id: number; readonly source: string; readonly extractor: string; readonly profile: string; readonly rowCount: number;
  readonly proposals: { readonly first: number; readonly last: number } | null; readonly checks: Json;
  readonly recordedBy: string; readonly recordedAt: string;
  /** Record format, and the algorithm and hash of the exact source bytes that were read. */
  readonly extractionVer: number; readonly hashAlg: string; readonly sourceHash: string;
}
/** A posted journal entry. number is its entry number (shown as JE-0001), proposalId the proposal it came from, and totalCents the total of its debit lines. */
export interface PostedEntry { readonly number: number; readonly proposalId: number; readonly date: string; readonly kind: EntryKind; readonly memo: string; readonly totalCents: bigint }

/** Options for opening or creating books. busyTimeoutMs is how long SQLite waits for a lock held by another process before failing. */
export interface BooksOptions {
  /** Source of timestamps for journal rows. Default: the system clock. Fixed clocks make fixtures reproducible. */
  readonly clock?: () => string;
  readonly busyTimeoutMs?: number;
  /** Date-vs-recorded_at guardrails. Default is warn-only so existing callers stay compatible. */
  readonly closeGuardrails?: { readonly strict?: boolean; readonly graceDays?: number };
}

