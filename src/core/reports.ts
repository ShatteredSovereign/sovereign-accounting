/**
 * Reports as plain data: the trial balance and the general ledger. Formatting for people is the
 * caller's job (the CLI prints them; later phases render workbooks and PDFs from the same data).
 * Sums are done in bigint in JS rather than SQL, so no total can overflow.
 */
import { fail } from './errors.ts';
import type { AccountClass, NormalSide } from './events.ts';
import { big, num, str, type Row, type Store } from './store.ts';
import { isoDate } from './validate.ts';

/** SQL expression for the latest display name of an accounts row aliased as `alias`. */
export function currentAccountNameSql(alias: string): string {
  return `COALESCE((SELECT r.name FROM account_renames r WHERE r.account_id = ${alias}.id ORDER BY r.id DESC LIMIT 1), ${alias}.name)`;
}

/** One account in a trial balance. balanceCents is the net balance with debits positive; debitCents and creditCents split it into the column it belongs in. */
export interface TrialBalanceRow {
  readonly account: string;
  readonly name: string;
  readonly class: AccountClass;
  readonly normal: NormalSide;
  /** Net balance, debit positive. */
  readonly balanceCents: bigint;
  readonly debitCents: bigint;
  readonly creditCents: bigint;
}

/** A trial balance as of a date (or all dates when asOf is null). balanced is true when total debits equal total credits. */
export interface TrialBalance {
  readonly asOf: string | null;
  readonly rows: readonly TrialBalanceRow[];
  readonly totalDebitCents: bigint;
  readonly totalCreditCents: bigint;
  readonly balanced: boolean;
}

function accountSums(store: Store, asOf: string | null, from: string | null = null): Map<string, bigint> {
  const sums = new Map<string, bigint>();
  const sql = `SELECT a.number, l.amount_cents FROM lines l JOIN entries e ON e.id = l.entry_id JOIN accounts a ON a.id = l.account_id
               WHERE (?1 IS NULL OR e.entry_date <= ?1) AND (?2 IS NULL OR e.entry_date >= ?2)`;
  for (const r of store.stmt(sql).iterate(asOf, from)) {
    const k = str(r.number);
    sums.set(k, (sums.get(k) ?? 0n) + big(r.amount_cents));
  }
  return sums;
}

/**
 * Places a signed debit-positive balance into trial-balance columns.
 * Abnormal balances (negative cash, debit-balance equity, credit-balance A/R) use the opposite
 * column so every amount stays non-negative and total debits still equal total credits.
 */
export function splitTrialBalanceColumns(balanceCents: bigint): { readonly debitCents: bigint; readonly creditCents: bigint } {
  if (balanceCents > 0n) return { debitCents: balanceCents, creditCents: 0n };
  if (balanceCents < 0n) return { debitCents: 0n, creditCents: -balanceCents };
  return { debitCents: 0n, creditCents: 0n };
}

function toTrialBalanceRow(a: Row, balance: bigint): TrialBalanceRow {
  const columns = splitTrialBalanceColumns(balance);
  return {
    account: str(a.number), name: str(a.name), class: str(a.class) as AccountClass, normal: str(a.normal) as NormalSide,
    balanceCents: balance, debitCents: columns.debitCents, creditCents: columns.creditCents,
  };
}

function trialBalanceFromSums(store: Store, asOf: string | null, sums: Map<string, bigint>): TrialBalance {
  const rows: TrialBalanceRow[] = [];
  let totalDebitCents = 0n;
  let totalCreditCents = 0n;
  const nameSql = currentAccountNameSql('a');
  for (const a of store.all(`SELECT a.number, ${nameSql} AS name, a.class, a.normal FROM accounts a ORDER BY a.number`)) {
    const balance = sums.get(str(a.number));
    if (balance === undefined || balance === 0n) continue;
    const row = toTrialBalanceRow(a, balance);
    totalDebitCents += row.debitCents;
    totalCreditCents += row.creditCents;
    rows.push(row);
  }
  return { asOf, rows, totalDebitCents, totalCreditCents, balanced: totalDebitCents === totalCreditCents };
}

/** Computes a trial balance as of a date (or across all posted dates when asOf is null). */
export function trialBalance(store: Store, asOf: string | null = null): TrialBalance {
  if (asOf !== null) isoDate(asOf, 'asOf');
  return trialBalanceFromSums(store, asOf, accountSums(store, asOf));
}

/**
 * Trial balance of posted entries whose dates fall in [from, to] inclusive.
 * Used by tax-year reports so prior-year activity cannot leak into the requested year.
 */
export function periodTrialBalance(store: Store, from: string, to: string): TrialBalance {
  const start = isoDate(from, 'from');
  const end = isoDate(to, 'to');
  if (start > end) fail('INVALID_INPUT', 'from must be on or before to');
  return trialBalanceFromSums(store, end, accountSums(store, end, start));
}

/** One posting line in the general ledger. entry is the journal entry number, amountCents is debit positive, and balanceCents is the running balance after the line. */
export interface LedgerLine {
  readonly date: string;
  readonly entry: number;
  readonly lineNo: number;
  readonly memo: string;
  readonly amountCents: bigint;
  readonly balanceCents: bigint;
}

/** The general ledger of one account: opening balance, its lines in date order, and closing balance, all in bigint cents. */
export interface LedgerAccount {
  readonly account: string;
  readonly name: string;
  readonly normal: NormalSide;
  readonly openingCents: bigint;
  readonly lines: readonly LedgerLine[];
  readonly closingCents: bigint;
}

/** Filters for the general ledger: one account number, and an inclusive date range (from, to, YYYY-MM-DD). */
export interface LedgerQuery {
  readonly account?: string;
  readonly from?: string;
  readonly to?: string;
}

/** General ledger for one account or all accounts with activity, optionally limited to a date range.
 *  The opening balance covers everything before `from`. */
export function generalLedger(store: Store, q: LedgerQuery = {}): LedgerAccount[] {
  const from = q.from === undefined ? null : isoDate(q.from, 'from');
  const to = q.to === undefined ? null : isoDate(q.to, 'to');
  const nameSql = currentAccountNameSql('a');
  const accounts = q.account === undefined
    ? store.all(`SELECT a.id, a.number, ${nameSql} AS name, a.normal FROM accounts a WHERE a.id IN (SELECT DISTINCT account_id FROM lines) ORDER BY a.number`)
    : store.all(`SELECT a.id, a.number, ${nameSql} AS name, a.normal FROM accounts a WHERE a.number = ?`, q.account);
  return accounts.map((a) => {
    const id = num(a.id);
    const opening = from === null ? 0n : sumBefore(store, id, from);
    let running = opening;
    const lines: LedgerLine[] = [];
    const sql = `SELECT e.entry_date, e.number, l.line_no, COALESCE(l.memo, e.memo) AS memo, l.amount_cents
                 FROM lines l JOIN entries e ON e.id = l.entry_id
                 WHERE l.account_id = ?1 AND (?2 IS NULL OR e.entry_date >= ?2) AND (?3 IS NULL OR e.entry_date <= ?3)
                 ORDER BY e.entry_date, e.number, l.line_no`;
    for (const r of store.stmt(sql).iterate(id, from, to)) {
      const amount = big(r.amount_cents);
      running += amount;
      lines.push({ date: str(r.entry_date), entry: num(r.number), lineNo: num(r.line_no), memo: str(r.memo), amountCents: amount, balanceCents: running });
    }
    return { account: str(a.number), name: str(a.name), normal: str(a.normal) as NormalSide, openingCents: opening, lines, closingCents: running };
  });
}

function sumBefore(store: Store, accountId: number, from: string): bigint {
  let total = 0n;
  const sql = 'SELECT l.amount_cents FROM lines l JOIN entries e ON e.id = l.entry_id WHERE l.account_id = ? AND e.entry_date < ?';
  for (const r of store.stmt(sql).iterate(accountId, from)) total += big(r.amount_cents);
  return total;
}
