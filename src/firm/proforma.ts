/**
 * Portable, versioned Proforma / SALY (Same-As-Last-Year) Import & Rollforward Engine
 * (sovereign.proforma.v1). Captures a client's institutional accounting knowledge — prior-year
 * ("blue") balances, COA-to-FS & tax-line mappings, W-2/1099/K-1/brokerage payer shells,
 * recurring AJE templates, carryforward schedules, and workpaper lead-sheet structure — and
 * rolls it forward cleanly into the next engagement year with automatic exception flags.
 * Pure, zero-I/O, exact bigint cents (FM-018, FM-019, FM-023, FM-026).
 */
import { canonicalize, type Json } from '../core/canonical.ts';
import { fail } from '../core/errors.ts';
import type { AccountClass } from '../core/events.ts';
import { sha256, toHex } from '../core/hash.ts';
import { assertCents, formatMoney } from '../core/money.ts';
import type { WorkspaceTier } from '../templates/coa-templates.ts';

/** Versioned schema identifier for portable SALY / Proforma packages. */
export const PROFORMA_SCHEMA_VERSION = 'sovereign.proforma.v1' as const;
const MIN_TAX_YEAR = 1900;
const MAX_TAX_YEAR = 2200;

/** One prior-year ("blue") account balance and institutional grouping record. */
export interface ProformaAccountRecord {
  readonly account: string;
  readonly name: string;
  readonly class: AccountClass;
  readonly priorBalanceCents: bigint;
  readonly fsGroup: string;
  readonly taxLine: string;
  readonly leadSheetRef: string | null;
}

/** One serialized prior-year account record inside the portable JSON contract. */
export interface SerializedProformaAccount {
  readonly account: string;
  readonly name: string;
  readonly class: AccountClass;
  readonly priorBalance: string;
  readonly priorBalanceCents: string;
  readonly fsGroup: string;
  readonly taxLine: string;
  readonly leadSheetRef: string | null;
}

/** Expected tax-document payer shell carried forward from prior year (W-2, 1099, K-1, brokerage). */
export interface PayerShell {
  readonly id: string;
  readonly kind: 'W-2' | '1099-NEC' | '1099-INT' | '1099-DIV' | '1099-B' | 'K-1' | 'BROKERAGE' | 'OTHER';
  readonly payerName: string;
  readonly tinLast4: string | null;
  readonly priorAmountCents: bigint;
  readonly expectedInCurrentYear: boolean;
}

/** Recurring adjusting journal entry template carried forward across years. */
export interface RecurringAjeTemplate {
  readonly id: string;
  readonly description: string;
  readonly lines: readonly { readonly account: string; readonly side: 'D' | 'C'; readonly defaultMemo: string }[];
}

/** Fixed-asset, depreciation, NOL, or capital-loss carryforward schedule item. */
export interface CarryforwardScheduleItem {
  readonly scheduleId: string;
  readonly kind: 'fixed-asset' | 'depreciation' | 'nol' | 'capital-loss' | 'charitable' | 'other';
  readonly description: string;
  readonly priorEndingCents: bigint;
}

/** Workpaper lead-sheet grouping structure carried forward across engagements. */
export interface LeadSheetTemplate {
  readonly ref: string;
  readonly title: string;
  readonly accountNumbers: readonly string[];
}

/** Input used to construct a canonical sovereign.proforma.v1 package. */
export interface ProformaInput {
  readonly clientId: string;
  readonly clientName: string;
  readonly tier: WorkspaceTier;
  readonly priorYear: number;
  readonly generatedAt: string;
  readonly booksHeadHash: string;
  readonly accounts: readonly ProformaAccountRecord[];
  readonly payerShells: readonly PayerShell[];
  readonly recurringAjeTemplates: readonly RecurringAjeTemplate[];
  readonly carryforwardSchedules: readonly CarryforwardScheduleItem[];
  readonly leadSheets: readonly LeadSheetTemplate[];
}

/** Portable, integrity-hashed sovereign.proforma.v1 JSON document. */
export interface ProformaPackage {
  readonly schemaVersion: typeof PROFORMA_SCHEMA_VERSION;
  readonly clientId: string;
  readonly clientName: string;
  readonly tier: WorkspaceTier;
  readonly priorYear: number;
  readonly generatedAt: string;
  readonly booksHeadHash: string;
  readonly accounts: readonly SerializedProformaAccount[];
  readonly payerShells: readonly (Omit<PayerShell, 'priorAmountCents'> & {
    readonly priorAmount: string;
    readonly priorAmountCents: string;
  })[];
  readonly recurringAjeTemplates: readonly RecurringAjeTemplate[];
  readonly carryforwardSchedules: readonly (Omit<CarryforwardScheduleItem, 'priorEndingCents'> & {
    readonly priorEnding: string;
    readonly priorEndingCents: string;
  })[];
  readonly leadSheets: readonly LeadSheetTemplate[];
  readonly integrity: {
    readonly algorithm: 'rfc8785-sha256';
    readonly payloadSha256: string;
  };
}

/** Current-year trial-balance row and received payer IDs passed into rollforwardSaly. */
export interface CurrentYearRollforwardInput {
  readonly currentYear: number;
  readonly currentBalances: readonly {
    readonly account: string;
    readonly name: string;
    readonly class: AccountClass;
    readonly balanceCents: bigint;
  }[];
  readonly receivedPayerIds: readonly string[];
}

/** One rolled-forward account row comparing PY ("blue") vs CY balance with carried mappings. */
export interface RolledForwardAccountRow {
  readonly account: string;
  readonly name: string;
  readonly class: AccountClass;
  readonly priorBalanceCents: bigint;
  readonly currentBalanceCents: bigint;
  readonly varianceCents: bigint;
  readonly fsGroup: string | null;
  readonly taxLine: string | null;
  readonly leadSheetRef: string | null;
  readonly status: 'carried' | 'missing-cy-activity' | 'unmapped-new-account';
}

/** Complete SALY rollforward report with automatic missing-PY and unmapped-CY exception flags. */
export interface SalyRollforwardReport {
  readonly clientId: string;
  readonly priorYear: number;
  readonly currentYear: number;
  readonly rows: readonly RolledForwardAccountRow[];
  readonly missingPriorYearAccounts: readonly string[];
  readonly unmappedCurrentYearAccounts: readonly string[];
  readonly missingPayerShellIds: readonly string[];
  readonly recurringAjeTemplates: readonly RecurringAjeTemplate[];
  readonly carryforwardSchedules: ProformaPackage['carryforwardSchedules'];
  readonly leadSheets: readonly LeadSheetTemplate[];
}

function digestProforma(body: Omit<ProformaPackage, 'integrity'>): string {
  return toHex(sha256(canonicalize(JSON.parse(JSON.stringify(body)) as Json)));
}

function serializeAccount(a: ProformaAccountRecord): SerializedProformaAccount {
  assertCents(a.priorBalanceCents, `proforma account ${a.account}`);
  return {
    account: a.account,
    name: a.name,
    class: a.class,
    priorBalance: formatMoney(a.priorBalanceCents, { grouping: false }),
    priorBalanceCents: a.priorBalanceCents.toString(),
    fsGroup: a.fsGroup,
    taxLine: a.taxLine,
    leadSheetRef: a.leadSheetRef,
  };
}

/** Build a deterministic, integrity-hashed sovereign.proforma.v1 package. */
function serializePayerShell(p: PayerShell): ProformaPackage['payerShells'][number] {
  assertCents(p.priorAmountCents, `payer shell ${p.id}`);
  return {
    id: p.id,
    kind: p.kind,
    payerName: p.payerName,
    tinLast4: p.tinLast4,
    expectedInCurrentYear: p.expectedInCurrentYear,
    priorAmount: formatMoney(p.priorAmountCents, { grouping: false }),
    priorAmountCents: p.priorAmountCents.toString(),
  };
}

function serializeCarryforward(c: CarryforwardScheduleItem): ProformaPackage['carryforwardSchedules'][number] {
  assertCents(c.priorEndingCents, `carryforward ${c.scheduleId}`);
  return {
    scheduleId: c.scheduleId,
    kind: c.kind,
    description: c.description,
    priorEnding: formatMoney(c.priorEndingCents, { grouping: false }),
    priorEndingCents: c.priorEndingCents.toString(),
  };
}

function byKey<T>(items: readonly T[], key: (x: T) => string): T[] {
  return [...items].sort((a, b) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0));
}

/** Build a deterministic, RFC 8785 integrity-hashed sovereign.proforma.v1 package. */
export function buildProformaPackage(input: ProformaInput): ProformaPackage {
  if (!Number.isInteger(input.priorYear) || input.priorYear < MIN_TAX_YEAR || input.priorYear > MAX_TAX_YEAR) {
    fail('INVALID_INPUT', `invalid priorYear "${input.priorYear}"`);
  }
  const body: Omit<ProformaPackage, 'integrity'> = {
    schemaVersion: PROFORMA_SCHEMA_VERSION,
    clientId: input.clientId,
    clientName: input.clientName,
    tier: input.tier,
    priorYear: input.priorYear,
    generatedAt: input.generatedAt,
    booksHeadHash: input.booksHeadHash,
    accounts: byKey(input.accounts, (a) => a.account).map(serializeAccount),
    payerShells: byKey(input.payerShells, (p) => p.id).map(serializePayerShell),
    recurringAjeTemplates: input.recurringAjeTemplates,
    carryforwardSchedules: byKey(input.carryforwardSchedules, (c) => c.scheduleId).map(serializeCarryforward),
    leadSheets: input.leadSheets,
  };
  return {
    ...body,
    integrity: { algorithm: 'rfc8785-sha256', payloadSha256: digestProforma(body) },
  };
}

/** Verify the RFC 8785 canonical SHA-256 digest of a sovereign.proforma.v1 package. */
export function verifyProformaIntegrity(pkg: ProformaPackage): boolean {
  const { integrity, ...body } = pkg;
  return digestProforma(body) === integrity.payloadSha256;
}

function buildPriorRow(
  py: SerializedProformaAccount,
  cy: CurrentYearRollforwardInput['currentBalances'][number] | undefined,
): RolledForwardAccountRow {
  const pyCents = BigInt(py.priorBalanceCents);
  const cyCents = cy?.balanceCents ?? 0n;
  const missingCy = pyCents !== 0n && cyCents === 0n;
  return {
    account: py.account,
    name: cy?.name ?? py.name,
    class: cy?.class ?? py.class,
    priorBalanceCents: pyCents,
    currentBalanceCents: cyCents,
    varianceCents: cyCents - pyCents,
    fsGroup: py.fsGroup,
    taxLine: py.taxLine,
    leadSheetRef: py.leadSheetRef,
    status: missingCy ? 'missing-cy-activity' : 'carried',
  };
}

/**
 * Roll forward a verified sovereign.proforma.v1 package into the next engagement year.
 * Carries all groupings and PY ("blue") reference balances forward and automatically flags:
 *  - missingPriorYearAccounts (PY activity != 0, CY activity == 0)
 *  - unmappedCurrentYearAccounts (new CY accounts absent from PY grouping map)
 *  - missingPayerShellIds (expected W-2/1099/K-1/brokerage payers not yet received in CY)
 */
function collectUnmappedCyRows(
  currentBalances: CurrentYearRollforwardInput['currentBalances'],
  pySeen: ReadonlySet<string>,
): { rows: RolledForwardAccountRow[]; unmapped: string[] } {
  const rows: RolledForwardAccountRow[] = [];
  const unmapped: string[] = [];
  for (const cy of currentBalances) {
    assertCents(cy.balanceCents, `CY balance ${cy.account}`);
    if (pySeen.has(cy.account)) continue;
    unmapped.push(cy.account);
    rows.push({
      account: cy.account,
      name: cy.name,
      class: cy.class,
      priorBalanceCents: 0n,
      currentBalanceCents: cy.balanceCents,
      varianceCents: cy.balanceCents,
      fsGroup: null,
      taxLine: null,
      leadSheetRef: null,
      status: 'unmapped-new-account',
    });
  }
  return { rows, unmapped };
}

/**
 * Roll forward a verified sovereign.proforma.v1 package into the next engagement year,
 * flagging missing prior-year activity, unmapped new accounts, and missing payer shells.
 */
export function rollforwardSaly(
  proforma: ProformaPackage,
  input: CurrentYearRollforwardInput,
): SalyRollforwardReport {
  if (!verifyProformaIntegrity(proforma)) {
    fail('CONFLICT', 'refusing SALY rollforward: proforma package integrity digest failed');
  }
  if (input.currentYear !== proforma.priorYear + 1) {
    fail('INVALID_INPUT', `rollforward currentYear must equal priorYear + 1 (${proforma.priorYear + 1})`);
  }
  const cyMap = new Map(input.currentBalances.map((r) => [r.account, r]));
  const pySeen = new Set(proforma.accounts.map((a) => a.account));
  const priorRows = proforma.accounts.map((py) => buildPriorRow(py, cyMap.get(py.account)));
  const missingPriorYearAccounts = priorRows.filter((r) => r.status === 'missing-cy-activity').map((r) => r.account);
  const { rows: newRows, unmapped: unmappedCurrentYearAccounts } = collectUnmappedCyRows(input.currentBalances, pySeen);
  const received = new Set(input.receivedPayerIds);
  const missingPayerShellIds = proforma.payerShells
    .filter((p) => p.expectedInCurrentYear && !received.has(p.id))
    .map((p) => p.id);

  return {
    clientId: proforma.clientId,
    priorYear: proforma.priorYear,
    currentYear: input.currentYear,
    rows: byKey([...priorRows, ...newRows], (r) => r.account),
    missingPriorYearAccounts,
    unmappedCurrentYearAccounts,
    missingPayerShellIds,
    recurringAjeTemplates: proforma.recurringAjeTemplates,
    carryforwardSchedules: proforma.carryforwardSchedules,
    leadSheets: proforma.leadSheets,
  };
}
