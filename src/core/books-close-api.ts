/**
 * Books-facing close, packet and year-end methods. Kept beside Books so the
 * ledger class stays within the repository file-size ratchet.
 */
import type { Json } from './canonical.ts';
import type { Proposal } from './books-types.ts';
import { importAjeV1 } from './books-aje-ops.ts';
import { closeHostOf, type BooksCloseSurface } from './books-propose.ts';
import { buildCloseExceptionReport } from './close-exceptions.ts';
import { serializeRedactedPacket } from './packet-redact.ts';
import { isoTimestamp } from './validate.ts';
import {
  finalizeYearEndClose,
  planBooksYearEndClose,
  proposeYearEndClose,
} from './books-year-end-ops.ts';
import type { CloseExceptionReport } from './close-exceptions.ts';
import type { PacketRedactScope } from './packet-redact.ts';
import type { YearEndClosePlan } from './year-end-close.ts';

export type { CloseExceptionReport } from './close-exceptions.ts';
export type { PacketRedactScope } from './packet-redact.ts';
export type { YearEndClosePlan } from './year-end-close.ts';

/** Plan a year-end close for an arbitrary through-date. */
export function planClose(surface: BooksCloseSurface, input: { throughDate: string; retainedEarningsAccount?: string }): YearEndClosePlan {
  return planBooksYearEndClose(closeHostOf(surface), input);
}

/** Propose the balanced closing entry. */
export function proposeClose(
  surface: BooksCloseSurface,
  input: { throughDate: string; retainedEarningsAccount?: string; source?: string },
  by: string,
): { plan: YearEndClosePlan; proposal: Proposal | null; source: string | null } {
  return proposeYearEndClose(closeHostOf(surface), input, by);
}

/** Record the milestone snapshot and lock through `throughDate`. */
export function finalizeClose(
  surface: BooksCloseSurface,
  input: { throughDate: string; reason: string; retainedEarningsAccount?: string; closingProposalId?: number; netIncomeCents?: bigint },
  by: string,
): { snapshotId: string; closedThrough: string | null; netIncomeCents: string; retainedEarningsCents: string } {
  return finalizeYearEndClose(closeHostOf(surface), input, by);
}

/** CPA close-exception report. */
export function exceptionsOf(surface: BooksCloseSurface): CloseExceptionReport {
  return buildCloseExceptionReport(surface.store, isoTimestamp(surface.clock()));
}

/** Import CPA-approved AJE v1 payloads. */
export function importAjes(surface: BooksCloseSurface, payload: unknown, by: string, fallbackSource: string): Proposal[] {
  return importAjeV1(closeHostOf(surface), payload, by, fallbackSource);
}

/** PII-redacted packet or exception JSON. */
export function redactCloseJson(value: Json, scope: PacketRedactScope = {}): Json {
  return serializeRedactedPacket(value, scope);
}
