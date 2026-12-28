/**
 * Decoupled Terms of Use Clickwrap & Tamper-Evident Local Acceptance Record.
 * TERMS_VERSION and its SHA-256 hash are decoupled from APP_VERSION so normal code updates
 * pass straight through with zero nag, while any Terms text change triggers fresh acceptance.
 */
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { fail } from '../core/errors.ts';
import { ensureSafeDir, readJsonFileOrNull, writeJsonAtomic } from '../modules/fs-atomic.ts';

/** Terms of Use version identifier — decoupled from package.json APP_VERSION. */
export const TERMS_VERSION = '2026-12-28.1';

/** Legal entity publishing the software and Terms of Use. */
export const TERMS_ENTITY = 'Infinite Systems LLC';

/** Bundled clickwrap Terms of Use text hashed with SHA-256 on every launch check. */
export const BUNDLED_TERMS_TEXT = [
  'SOVEREIGN ACCOUNTING — TERMS OF USE & DISCLAIMER (INFINITE SYSTEMS LLC)',
  `Terms Version: ${TERMS_VERSION}`,
  '',
  '1. INFINITE SYSTEMS SOURCE-AVAILABLE LICENSE 1.0 & ZERO LIABILITY CAP ($0):',
  'This software is licensed under the Infinite Systems Source-Available License 1.0. You may view,',
  'download, clone, and audit the source for security review, verification of formulas and accounting',
  'or tax math, and personal non-commercial evaluation. Production, commercial, business, or',
  'client-facing use requires a Commercial License from Infinite Systems LLC',
  '(https://infinitesystems.org). The software is provided strictly "AS IS", without warranty of any',
  'kind, express or implied. To the maximum extent permitted by law, Infinite Systems LLC total',
  'aggregate liability for any claim arising out of or relating to this software is capped at $0 USD.',
  '',
  '2. NOT TAX, ACCOUNTING, OR LEGAL ADVICE:',
  'Sovereign Accounting is a local deterministic bookkeeping and workpaper tool. It does not provide',
  'tax, accounting, audit, or legal advice. You (and, where applicable, your CPA or licensed preparer)',
  'are solely responsible for reviewing and verifying every line, figure, election, and schedule before',
  'exporting, relying upon, or filing any financial statement or tax return.',
  '',
  '3. B2B & CPA FIRM INDEMNIFICATION:',
  'If you use this software on behalf of a business, accounting practice, or CPA firm, that entity agrees',
  'to defend, indemnify, and hold harmless Infinite Systems LLC and its principals from third-party claims,',
  'penalties, or damages resulting from your client engagements, filings, or configuration choices.',
  '',
  '4. UPDATES & TERMS CHANGES:',
  'Your acceptance covers this software and subsequent code updates unless these Terms themselves change.',
  'If any wording of these Terms changes, the application will require a fresh acceptance before unlocking.',
].join('\n');

/** Tamper-evident local acceptance record written to the user data directory. */
export interface TermsAcceptanceRecord {
  readonly schemaVersion: '1.0.0';
  readonly termsVersion: string;
  readonly termsHash: string;
  readonly appVersion: string;
  readonly acceptedBy: string;
  readonly firmName: string;
  readonly acceptedAt: string;
  readonly recordHash: string;
}

/** Result of evaluating whether the user has accepted the current bundled Terms. */
export interface TermsCheckResult {
  readonly accepted: boolean;
  readonly requiresReacceptance: boolean;
  readonly reason: 'accepted' | 'not-accepted' | 'terms-hash-changed' | 'record-tampered';
  readonly currentTermsVersion: string;
  readonly currentTermsHash: string;
  readonly record: TermsAcceptanceRecord | null;
}

/** Options for recording a user's clickwrap Terms acceptance. */
export interface RecordTermsInput {
  readonly acceptedBy: string;
  readonly firmName?: string;
  readonly appVersion: string;
  readonly termsVersion?: string;
  readonly termsText?: string;
}

/** Computes a deterministic SHA-256 hex digest of normalized Terms text. */
export function computeTermsHash(text: string = BUNDLED_TERMS_TEXT): string {
  const normalized = text.replace(/\r\n/g, '\n').trim();
  return createHash('sha256').update(normalized, 'utf8').digest('hex');
}

function computeRecordHash(fields: Omit<TermsAcceptanceRecord, 'recordHash'>): string {
  const payload = [
    fields.schemaVersion,
    fields.termsVersion,
    fields.termsHash,
    fields.appVersion,
    fields.acceptedBy,
    fields.firmName,
    fields.acceptedAt,
  ].join('|');
  return createHash('sha256').update(payload, 'utf8').digest('hex');
}

function acceptancePath(dataDir: string): string {
  return join(ensureSafeDir(dataDir), '.sovereign', 'terms-acceptance.json');
}

/** Verifies the internal SHA-256 tamper-evident hash on a TermsAcceptanceRecord. */
export function verifyTermsRecordIntegrity(record: TermsAcceptanceRecord): boolean {
  const expected = computeRecordHash({
    schemaVersion: record.schemaVersion,
    termsVersion: record.termsVersion,
    termsHash: record.termsHash,
    appVersion: record.appVersion,
    acceptedBy: record.acceptedBy,
    firmName: record.firmName,
    acceptedAt: record.acceptedAt,
  });
  return record.recordHash === expected;
}

/**
 * Checks whether the active data directory holds a valid acceptance for the current Terms hash.
 * Code updates that leave termsText unchanged pass straight through without re-prompting.
 */
export function checkTermsStatus(
  dataDir: string,
  options: { readonly termsVersion?: string; readonly termsText?: string } = {},
): TermsCheckResult {
  const currentTermsVersion = options.termsVersion ?? TERMS_VERSION;
  const currentTermsHash = computeTermsHash(options.termsText ?? BUNDLED_TERMS_TEXT);
  const record = readJsonFileOrNull(acceptancePath(dataDir)) as TermsAcceptanceRecord | null;
  let reason: TermsCheckResult['reason'] = 'accepted';
  if (record === null) reason = 'not-accepted';
  else if (!verifyTermsRecordIntegrity(record)) reason = 'record-tampered';
  else if (record.termsHash !== currentTermsHash) reason = 'terms-hash-changed';
  const accepted = reason === 'accepted';
  return {
    accepted,
    requiresReacceptance: !accepted,
    reason,
    currentTermsVersion,
    currentTermsHash,
    record,
  };
}

/** Records a tamper-evident clickwrap Terms acceptance atomically in the local data directory. */
export function recordTermsAcceptance(dataDir: string, input: RecordTermsInput): TermsAcceptanceRecord {
  const acceptedBy = input.acceptedBy.trim();
  if (acceptedBy.length === 0) {
    fail('INVALID_INPUT', 'Name of accepting user or CPA is required');
  }
  const termsVersion = input.termsVersion ?? TERMS_VERSION;
  const termsHash = computeTermsHash(input.termsText ?? BUNDLED_TERMS_TEXT);
  const base: Omit<TermsAcceptanceRecord, 'recordHash'> = {
    schemaVersion: '1.0.0',
    termsVersion,
    termsHash,
    appVersion: input.appVersion.trim() || '0.0.0',
    acceptedBy,
    firmName: (input.firmName ?? '').trim(),
    acceptedAt: new Date().toISOString(),
  };
  const record: TermsAcceptanceRecord = { ...base, recordHash: computeRecordHash(base) };
  writeJsonAtomic(acceptancePath(dataDir), record);
  return record;
}
