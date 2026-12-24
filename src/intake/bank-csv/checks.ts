/**
 * The checks a bank CSV extraction runs on its own output, so a person reviews numbers that code
 * has already tied out where it can. Nothing here changes a row; it only reports.
 *
 * - Totals: money in, money out and net, in cents.
 * - Running balance: when the file has a balance column, every row must move the balance by
 *   exactly its amount, read oldest-first or newest-first (banks do both). Breaks are listed by line.
 * - Possible duplicates: rows with the same date, amount and description. Two coffees on one day
 *   are real, so these are flagged for a person, never dropped.
 * - Formula-looking text: a description a spreadsheet could run as a formula. It is stored as
 *   plain text, and every CSV export neutralises it.
 */
export interface CheckedRow {
  readonly line: number;
  readonly date: string;
  readonly description: string;
  readonly amountCents: bigint;
  readonly balanceCents: bigint | null;
  readonly formulaLike: boolean;
}

/** Result of checking a running balance column: tied, not tied (with the lines that break), no balance column, or too few rows to check. */
export interface BalanceCheck {
  readonly status: 'tied' | 'not_tied' | 'no_balance_column' | 'too_few_rows';
  readonly order?: 'oldest_first' | 'newest_first';
  readonly openingCents?: string;
  readonly closingCents?: string;
  readonly breaks?: readonly number[];
}

/** Self-checks on a parsed statement: row count, money in, out and net (cents as strings), date range, running balance, possible duplicate rows and formula-looking lines. */
export interface BankChecks {
  readonly rows: number;
  readonly inCents: string;
  readonly outCents: string;
  readonly netCents: string;
  readonly from: string | null;
  readonly to: string | null;
  readonly balance: BalanceCheck;
  readonly possibleDuplicates: readonly (readonly number[])[];
  readonly formulaLike: readonly number[];
}

const MAX_LISTED = 50;

/** Runs running-balance tie-out, duplicate detection, and formula-cell checks over parsed bank rows. */
export function runChecks(rows: readonly CheckedRow[]): BankChecks {
  let inC = 0n;
  let outC = 0n;
  for (const r of rows) {
    if (r.amountCents > 0n) inC += r.amountCents;
    else outC -= r.amountCents;
  }
  const dates = rows.map((r) => r.date).sort();
  return {
    rows: rows.length,
    inCents: inC.toString(),
    outCents: outC.toString(),
    netCents: (inC - outC).toString(),
    from: dates[0] ?? null,
    to: dates[dates.length - 1] ?? null,
    balance: balanceCheck(rows),
    possibleDuplicates: duplicates(rows),
    formulaLike: rows.filter((r) => r.formulaLike).map((r) => r.line).slice(0, MAX_LISTED),
  };
}

function balanceCheck(rows: readonly CheckedRow[]): BalanceCheck {
  if (!rows.some((r) => r.balanceCents !== null)) return { status: 'no_balance_column' };
  if (rows.length < 2) return { status: 'too_few_rows' };
  const forward = breaksReading(rows, true);
  const backward = breaksReading(rows, false);
  const oldestFirst = forward.length <= backward.length;
  const breaks = oldestFirst ? forward : backward;
  return buildBalanceResult(rows, oldestFirst, breaks);
}

function openingField(first: CheckedRow | undefined): { openingCents?: string } {
  if (first === undefined || first.balanceCents === null) return {};
  return { openingCents: (first.balanceCents - first.amountCents).toString() };
}

function closingField(last: CheckedRow | undefined): { closingCents?: string } {
  if (last === undefined || last.balanceCents === null) return {};
  return { closingCents: last.balanceCents.toString() };
}

function buildBalanceResult(rows: readonly CheckedRow[], oldestFirst: boolean, breaks: readonly number[]): BalanceCheck {
  const first = rows[oldestFirst ? 0 : rows.length - 1];
  const last = rows[oldestFirst ? rows.length - 1 : 0];
  return {
    status: breaks.length === 0 ? 'tied' : 'not_tied',
    order: oldestFirst ? 'oldest_first' : 'newest_first',
    ...openingField(first),
    ...closingField(last),
    breaks: breaks.slice(0, MAX_LISTED),
  };
}

function stepMatches(older: CheckedRow, newer: CheckedRow): boolean {
  if (older.balanceCents === null || newer.balanceCents === null) return false;
  return newer.balanceCents === older.balanceCents + newer.amountCents;
}

/** Lines where the running balance does not move by exactly the row's amount. */
function breaksReading(rows: readonly CheckedRow[], oldestFirst: boolean): number[] {
  const breaks: number[] = [];
  for (let i = 1; i < rows.length; i++) {
    const older = oldestFirst ? rows[i - 1] : rows[i];
    const newer = oldestFirst ? rows[i] : rows[i - 1];
    if (older !== undefined && newer !== undefined && !stepMatches(older, newer)) {
      breaks.push(newer.line);
    }
  }
  return breaks;
}

function duplicates(rows: readonly CheckedRow[]): number[][] {
  const groups = new Map<string, number[]>();
  for (const r of rows) {
    const key = r.date + '\u0000' + r.amountCents.toString() + '\u0000' + r.description;
    const g = groups.get(key);
    if (g) g.push(r.line);
    else groups.set(key, [r.line]);
  }
  return [...groups.values()].filter((g) => g.length > 1).slice(0, MAX_LISTED);
}
