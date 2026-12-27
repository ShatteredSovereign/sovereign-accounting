/**
 * Maps imported accounts onto the books chart. Trial-balance imports keep the client's
 * own codes and names instead of silently adopting template labels or remapping by name.
 */
import type { Books } from '../core/books.ts';
import type { Account } from '../core/books-queries.ts';
import { fail } from '../core/errors.ts';
import type { AccountClass } from '../core/events.ts';
import type { MigrationAccount, PreviewMappedAccount, PreviewUnmappedAccount } from './types.ts';

const BASE_CODE_ASSET = 1500;
const BASE_CODE_LIABILITY = 2500;
const BASE_CODE_EQUITY = 3500;
const BASE_CODE_REVENUE = 4500;
const BASE_CODE_EXPENSE = 6500;
const BASE_CODE_FALLBACK = 9000;

const CLASS_CODE_BASE: ReadonlyMap<AccountClass, number> = new Map<AccountClass, number>([
  ['A', BASE_CODE_ASSET],
  ['L', BASE_CODE_LIABILITY],
  ['E', BASE_CODE_EQUITY],
  ['R', BASE_CODE_REVENUE],
  ['X', BASE_CODE_EXPENSE],
]);

/** Result of resolving imported accounts against the live chart. */
export interface ResolvedAccountMappings {
  readonly mapped: PreviewMappedAccount[];
  readonly unmapped: PreviewUnmappedAccount[];
  readonly nameToNumber: Map<string, string>;
  readonly codeToNumber: Map<string, string>;
  readonly renames: readonly { number: string; from: string; to: string }[];
  readonly warnings: readonly string[];
}

function allocateCode(cls: AccountClass, preferred: string, used: Set<string>): string {
  if (preferred !== '' && !used.has(preferred)) {
    used.add(preferred);
    return preferred;
  }
  let n = CLASS_CODE_BASE.get(cls) ?? BASE_CODE_FALLBACK;
  while (used.has(String(n))) n++;
  const code = String(n);
  used.add(code);
  return code;
}

function findMatch(
  account: MigrationAccount,
  byNumber: ReadonlyMap<string, Account>,
  byName: ReadonlyMap<string, Account>,
  preserveClientCodes: boolean,
): Account | undefined {
  if (account.code !== '') {
    const byCode = byNumber.get(account.code.toLowerCase());
    if (byCode !== undefined) return byCode;
    if (preserveClientCodes) return undefined;
  }
  return byName.get(account.name.toLowerCase());
}

function noteRename(books: Books, match: Account, importedName: string, renames: { number: string; from: string; to: string }[]): void {
  if (match.name === importedName) return;
  if (books.accountHasPostings(match.number)) {
    fail('CONFLICT', `Account ${match.number} is posted as "${match.name}" and cannot be silently relabeled "${importedName}"`);
  }
  renames.push({ number: match.number, from: match.name, to: importedName });
}

interface MapState {
  readonly byNumber: ReadonlyMap<string, Account>;
  readonly byName: ReadonlyMap<string, Account>;
  readonly usedNumbers: Set<string>;
  readonly mapped: PreviewMappedAccount[];
  readonly unmapped: PreviewUnmappedAccount[];
  readonly nameToNumber: Map<string, string>;
  readonly codeToNumber: Map<string, string>;
  readonly renames: { number: string; from: string; to: string }[];
  readonly warnings: string[];
  readonly preserveClientCodes: boolean;
}

function rememberCode(state: MapState, code: string, number: string): void {
  if (code !== '') state.codeToNumber.set(code.toLowerCase(), number);
}

function mapMatchedAccount(books: Books, a: MigrationAccount, match: Account, state: MapState): void {
  if (state.preserveClientCodes) {
    noteRename(books, match, a.name, state.renames);
    if (match.name !== a.name) state.warnings.push(`Will rename ${match.number} from "${match.name}" to "${a.name}"`);
  }
  const targetName = state.preserveClientCodes ? a.name : match.name;
  state.mapped.push({ sourceName: a.name, targetNumber: match.number, targetName, accountClass: match.class });
  state.nameToNumber.set(a.name.toLowerCase(), match.number);
  rememberCode(state, a.code, match.number);
}

function mapOneAccount(books: Books, a: MigrationAccount, state: MapState): void {
  const match = findMatch(a, state.byNumber, state.byName, state.preserveClientCodes);
  if (match !== undefined) {
    mapMatchedAccount(books, a, match, state);
    return;
  }
  const suggestedCode = allocateCode(a.suggestedClass, a.code, state.usedNumbers);
  state.unmapped.push({ sourceName: a.name, suggestedCode, suggestedClass: a.suggestedClass, sourceType: a.sourceType });
  state.nameToNumber.set(a.name.toLowerCase(), suggestedCode);
  rememberCode(state, a.code !== '' ? a.code : suggestedCode, suggestedCode);
}

/** Resolves imported accounts to existing or suggested chart numbers. */
export function resolveAccountMappings(
  books: Books,
  allAccounts: readonly MigrationAccount[],
  preserveClientCodes: boolean,
): ResolvedAccountMappings {
  const existing = books.accounts();
  const usedNumbers = new Set(existing.map((a) => a.number));
  const byNumber = new Map(existing.map((a) => [a.number.toLowerCase(), a]));
  const byName = new Map(existing.map((a) => [a.name.toLowerCase(), a]));
  const mapped: PreviewMappedAccount[] = [];
  const unmapped: PreviewUnmappedAccount[] = [];
  const nameToNumber = new Map<string, string>();
  const codeToNumber = new Map<string, string>();
  const renames: { number: string; from: string; to: string }[] = [];
  const warnings: string[] = [];

  for (const a of allAccounts) {
    mapOneAccount(books, a, { byNumber, byName, usedNumbers, mapped, unmapped, nameToNumber, codeToNumber, renames, warnings, preserveClientCodes });
  }
  return { mapped, unmapped, nameToNumber, codeToNumber, renames, warnings };
}

/** Applies unused-account renames recorded during trial-balance mapping. */
export function applyImportedAccountRenames(
  books: Books,
  renames: readonly { number: string; from: string; to: string }[],
  actor: string,
): void {
  for (const rename of renames) books.renameAccount(rename.number, rename.to, actor);
}
