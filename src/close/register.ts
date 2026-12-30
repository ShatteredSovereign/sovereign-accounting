/**
 * Close-workpaper register stored beside the books file, never inside books.sqlite.
 * Opening existing books therefore leaves the SQLite file untouched. Writes are atomic.
 */
import { existsSync } from 'node:fs';
import { readRegularFileSync, writeAtomicFile } from '../backup/fs-safe.ts';
import { fail } from '../core/errors.ts';
import { parseBankAmount } from '../intake/bank-csv/amount.ts';

/** Parse ordinary dollar input such as "1,234.56" or "$12.00". Empty is refused. */
export function parseDollarInput(raw: string, label: string): bigint {
  const parsed = parseBankAmount(raw);
  if (parsed === null) fail('INVALID_INPUT', `${label} is required`);
  return parsed;
}

/** Parse optional dollar input; blank means zero. */
export function parseDollarOrZero(raw: string, label: string): bigint {
  if (raw.trim() === '') return 0n;
  return parseDollarInput(raw, label);
}

export const CLOSE_REGISTER_SCHEMA = 'sovereign.close-register.v1' as const;

/** One opening or takeover balance line in cents. */
export interface CloseBalanceLine {
  readonly account: string;
  readonly name: string;
  readonly cents: string;
}

/** Prior-year tax takeover facts that are not themselves journal entries. */
export interface PriorYearTakeover {
  readonly asOf: string;
  readonly aaaCents: string;
  readonly aepCents: string;
  readonly stockBasisCents: string;
  readonly debtBasisCents: string;
  readonly notes: string;
}

/** One fixed asset on the close register. */
export interface CloseFixedAsset {
  readonly assetId: string;
  readonly name: string;
  readonly costCents: string;
  readonly salvageCents: string;
  readonly placedInService: string;
  readonly method: string;
  readonly usefulLifeYears: number;
  readonly propertyClass: string;
  readonly accumDeprCents: string;
  readonly disposedOn: string | null;
  readonly proceedsCents: string;
}

/** One loan or line of credit on the close register. */
export interface CloseLoan {
  readonly loanId: string;
  readonly name: string;
  readonly beginningPrincipalCents: string;
  readonly annualRateBps: number;
  readonly paymentCents: string;
  readonly liabilityAccount: string;
  readonly interestAccount: string;
  readonly cashAccount: string;
}

/** Vendor roster row plus YTD payments entered or rolled up for 1099. */
export interface CloseVendor {
  readonly vendorId: string;
  readonly legalName: string;
  readonly classification: string;
  readonly w9OnFile: boolean;
  readonly ytdPaidCents: string;
  readonly form: '1099-NEC' | '1099-MISC' | 'none';
}

/** Property or class tag on a proposal or posted entry. */
export interface CloseClassTag {
  readonly proposalId: number;
  readonly className: string;
}

/** One intake result shown to the CPA, including files that could not be parsed. */
export interface CloseIntakeItem {
  readonly filename: string;
  readonly kind: string;
  readonly sourceNo: string | null;
  readonly status: 'proposed' | 'stored' | 'duplicate' | 'unparsed' | 'error';
  readonly proposedCount: number;
  readonly message: string;
}

/** Full sidecar register for one books file. */
export interface CloseRegister {
  readonly schemaVersion: typeof CLOSE_REGISTER_SCHEMA;
  openingAsOf: string;
  openingLines: CloseBalanceLine[];
  takeover: PriorYearTakeover | null;
  assets: CloseFixedAsset[];
  loans: CloseLoan[];
  vendors: CloseVendor[];
  classTags: CloseClassTag[];
  intake: CloseIntakeItem[];
  cutoffNotes: string[];
}

/** Empty register used when no sidecar exists yet. */
export function emptyCloseRegister(): CloseRegister {
  return {
    schemaVersion: CLOSE_REGISTER_SCHEMA,
    openingAsOf: '',
    openingLines: [],
    takeover: null,
    assets: [],
    loans: [],
    vendors: [],
    classTags: [],
    intake: [],
    cutoffNotes: [],
  };
}

/** Sidecar path next to books.sqlite. Never written into the SQLite file. */
export function closeRegisterPath(booksPath: string): string {
  return `${booksPath}.close.json`;
}

function asRecord(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    fail('INVALID_INPUT', 'close register must be a JSON object');
  }
  return value as Record<string, unknown>;
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function asString(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback;
}

/** Load the sidecar register, or an empty one when the file has never used close workpapers. */
export function loadCloseRegister(booksPath: string): CloseRegister {
  const path = closeRegisterPath(booksPath);
  if (!existsSync(path)) return emptyCloseRegister();
  const parsed: unknown = JSON.parse(readRegularFileSync(path).toString('utf8'));
  const rec = asRecord(parsed);
  if (rec['schemaVersion'] !== CLOSE_REGISTER_SCHEMA) {
    fail('INVALID_INPUT', 'close register schema is not sovereign.close-register.v1');
  }
  const empty = emptyCloseRegister();
  return {
    ...empty,
    openingAsOf: asString(rec['openingAsOf']),
    openingLines: asArray(rec['openingLines']) as CloseBalanceLine[],
    takeover: (rec['takeover'] ?? null) as PriorYearTakeover | null,
    assets: asArray(rec['assets']) as CloseFixedAsset[],
    loans: asArray(rec['loans']) as CloseLoan[],
    vendors: asArray(rec['vendors']) as CloseVendor[],
    classTags: asArray(rec['classTags']) as CloseClassTag[],
    intake: asArray(rec['intake']) as CloseIntakeItem[],
    cutoffNotes: asArray(rec['cutoffNotes']).filter((n): n is string => typeof n === 'string'),
  };
}

/** Persist the sidecar register atomically. Does not open or rewrite books.sqlite. */
export function saveCloseRegister(booksPath: string, register: CloseRegister): void {
  writeAtomicFile(closeRegisterPath(booksPath), `${JSON.stringify(register, null, 2)}\n`);
}

/** Append intake outcomes so the Transactions screen can show every file, including failures. */
export function appendIntakeItems(booksPath: string, items: readonly CloseIntakeItem[]): CloseRegister {
  const register = loadCloseRegister(booksPath);
  register.intake = [...register.intake, ...items].slice(-500);
  saveCloseRegister(booksPath, register);
  return register;
}
