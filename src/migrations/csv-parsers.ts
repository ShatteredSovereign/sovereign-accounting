/**
 * Deterministic CSV migration parsers for QuickBooks Online, Xero, Wave, and Generic Trial Balance.
 * Enforces exact bigint cents (FM-023), zero-variance balancing, and untrusted-text sanitization.
 */
import { normalizeCsvHeader, readCsv } from '../core/csv.ts';
import { fail } from '../core/errors.ts';
import {
  normalizeImportDate,
  parseMoneyCentsStrict,
  sanitizeImportText,
  suggestAccountClass,
} from './sanitize.ts';
import type {
  MigrationAccount,
  MigrationSource,
  MigrationSplit,
  MigrationTransaction,
  ParsedMigration,
} from './types.ts';

interface CsvRow {
  readonly line: number;
  readonly fields: readonly string[];
}

interface CsvTable {
  readonly headerMap: ReadonlyMap<string, number>;
  readonly detectedHeaders: readonly string[];
  readonly rows: readonly CsvRow[];
}

const TB_NAME_ALIASES = ['name', 'account', 'account name', 'acct name'] as const;
const TB_CODE_ALIASES = ['code', 'account code', 'account number', 'number', 'acctnum', 'acct code', 'acct number', 'acct'] as const;
const TB_DEDICATED_NAME_ALIASES = ['name', 'account name', 'acct name'] as const;
const TB_DEBIT_ALIASES = ['debit', 'debits', 'debit balance', 'debitbalance', 'ending debit'] as const;
const TB_CREDIT_ALIASES = ['credit', 'credits', 'credit balance', 'creditbalance', 'ending credit'] as const;
const TB_EXPECTED_COLUMNS = 'account code (account_code, acct_code, code, account), account name (account_name, acct_name, name), debit (debit, debit_balance, ending_debit), and credit (credit, credit_balance, ending_credit)';

interface TxGroup {
  readonly externalRef: string;
  readonly date: string;
  readonly memo: string;
  readonly splits: MigrationSplit[];
  readonly firstLine: number;
}

function rememberHeader(headerMap: Map<string, number>, detectedHeaders: string[], raw: string, index: number): void {
  const trimmed = raw.trim();
  if (trimmed !== '') detectedHeaders.push(trimmed);
  const key = normalizeCsvHeader(raw);
  if (key !== '' && !headerMap.has(key)) headerMap.set(key, index);
}

function loadCsvTable(rawText: string): CsvTable {
  const records = readCsv(rawText).filter((r) => r.fields.some((f) => f.trim() !== ''));
  if (records.length < 2) fail('INVALID_INPUT', 'CSV migration file requires a header row and at least one data row');
  const header = records[0];
  if (header === undefined) fail('INVALID_INPUT', 'Missing CSV header row');
  const headerMap = new Map<string, number>();
  const detectedHeaders: string[] = [];
  for (let i = 0; i < header.fields.length; i++) rememberHeader(headerMap, detectedHeaders, header.fields[i] ?? '', i);
  return { headerMap, detectedHeaders, rows: records.slice(1) };
}

function pickField(fields: readonly string[], map: ReadonlyMap<string, number>, aliases: readonly string[]): string {
  for (const a of aliases) {
    const idx = map.get(a);
    if (idx !== undefined) return (fields[idx] ?? '').trim();
  }
  return '';
}

function hasAnyHeader(map: ReadonlyMap<string, number>, aliases: readonly string[]): boolean {
  return aliases.some((a) => map.has(a));
}

function cleanWithCount(raw: string, counter: { count: number }): string {
  const r = sanitizeImportText(raw);
  if (r.modified) counter.count++;
  return r.value;
}

interface TbRowParsed {
  readonly account: MigrationAccount;
  readonly debit: bigint;
  readonly credit: bigint;
}

function pickTbCode(fields: readonly string[], map: ReadonlyMap<string, number>): string {
  const dedicated = pickField(fields, map, TB_CODE_ALIASES);
  if (dedicated !== '') return dedicated;
  if (hasAnyHeader(map, TB_DEDICATED_NAME_ALIASES) && map.has('account')) return pickField(fields, map, ['account']);
  return '';
}

function parseTbRow(row: CsvRow, map: ReadonlyMap<string, number>, counter: { count: number }): TbRowParsed | null {
  const name = cleanWithCount(pickField(row.fields, map, TB_NAME_ALIASES), counter);
  if (name === '' || name.toLowerCase() === 'total') return null;
  const code = cleanWithCount(pickTbCode(row.fields, map), counter);
  const srcType = cleanWithCount(pickField(row.fields, map, ['type', 'account type', 'class']), counter);
  const debit = parseMoneyCentsStrict(pickField(row.fields, map, TB_DEBIT_ALIASES), 'line ' + String(row.line) + ' debit');
  const credit = parseMoneyCentsStrict(pickField(row.fields, map, TB_CREDIT_ALIASES), 'line ' + String(row.line) + ' credit');
  if (debit < 0n || credit < 0n) fail('INVALID_INPUT', 'Negative debit/credit on trial balance line ' + String(row.line));
  return { account: { code, name, sourceType: srcType, suggestedClass: suggestAccountClass(srcType, name, code) }, debit, credit };
}

function refuseEmptyTrialBalance(accountCount: number, detectedHeaders: readonly string[]): void {
  if (accountCount !== 0) return;
  fail(
    'INVALID_INPUT',
    'Trial balance CSV imported 0 accounts. Detected headers: ' + detectedHeaders.join(', ')
      + '. Expected columns: ' + TB_EXPECTED_COLUMNS + '.',
  );
}

function buildTrialBalanceResult(source: MigrationSource, table: CsvTable, openingDate: string): ParsedMigration {
  const accounts: MigrationAccount[] = [];
  const splits: MigrationSplit[] = [];
  const counter = { count: 0 };
  let totalDebits = 0n;
  let totalCredits = 0n;

  for (const row of table.rows) {
    const p = parseTbRow(row, table.headerMap, counter);
    if (p === null) continue;
    totalDebits += p.debit;
    totalCredits += p.credit;
    accounts.push(p.account);
    if (p.debit !== p.credit) {
      splits.push({ accountName: p.account.name, accountCode: p.account.code, amountCents: p.debit - p.credit, memo: 'Opening balance: ' + p.account.name });
    }
  }
  refuseEmptyTrialBalance(accounts.length, table.detectedHeaders);
  if (totalDebits !== totalCredits) fail('UNBALANCED', 'Trial balance is out of balance: debits ' + totalDebits.toString() + ' != credits ' + totalCredits.toString());
  const transactions: MigrationTransaction[] = splits.length >= 2
    ? [{ externalRef: 'tb-' + openingDate, date: openingDate, memo: 'Opening Trial Balance Import', splits }]
    : [];
  return { source, accounts, transactions, warnings: [], sanitizedFieldCount: counter.count };
}

function parseCoaOnly(source: MigrationSource, table: CsvTable): ParsedMigration {
  const accounts: MigrationAccount[] = [];
  const counter = { count: 0 };
  for (const row of table.rows) {
    const name = cleanWithCount(pickField(row.fields, table.headerMap, TB_NAME_ALIASES), counter);
    if (name === '') continue;
    const code = cleanWithCount(pickTbCode(row.fields, table.headerMap), counter);
    const srcType = cleanWithCount(pickField(row.fields, table.headerMap, ['type', 'account type', 'detail type']), counter);
    accounts.push({ code, name, sourceType: srcType, suggestedClass: suggestAccountClass(srcType, name, code) });
  }
  return { source, accounts, transactions: [], warnings: [], sanitizedFieldCount: counter.count };
}

function readRowAmount(row: CsvRow, map: ReadonlyMap<string, number>): bigint {
  const debitStr = pickField(row.fields, map, TB_DEBIT_ALIASES);
  const creditStr = pickField(row.fields, map, TB_CREDIT_ALIASES);
  if (debitStr !== '' || creditStr !== '') {
    return parseMoneyCentsStrict(debitStr, 'line ' + String(row.line) + ' debit') -
      parseMoneyCentsStrict(creditStr, 'line ' + String(row.line) + ' credit');
  }
  return parseMoneyCentsStrict(pickField(row.fields, map, ['amount', 'net']), 'line ' + String(row.line) + ' amount');
}

function extractTxRow(
  row: CsvRow,
  map: ReadonlyMap<string, number>,
  counter: { count: number },
): { txId: string; date: string; memo: string; acctCode: string; split: MigrationSplit } | null {
  const rawDate = pickField(row.fields, map, ['date', 'transaction date']);
  if (rawDate === '') return null;
  const date = normalizeImportDate(rawDate, 'line ' + String(row.line) + ' date');
  const acctName = cleanWithCount(pickField(row.fields, map, ['account', 'account name', 'acct name', 'split']), counter);
  if (acctName === '') fail('INVALID_INPUT', 'Missing account on CSV line ' + String(row.line));
  const acctCode = cleanWithCount(pickField(row.fields, map, TB_CODE_ALIASES), counter);
  const memo = cleanWithCount(pickField(row.fields, map, ['memo', 'memo/description', 'description', 'transaction description']) || 'Imported transaction', counter);
  const txId = cleanWithCount(pickField(row.fields, map, ['transaction id', 'num', 'reference', 'ref', 'id']) || date + '|' + memo, counter);
  const amountCents = readRowAmount(row, map);
  return { txId, date, memo, acctCode, split: { accountName: acctName, accountCode: acctCode, amountCents, memo } };
}

function finalizeGroups(groups: ReadonlyMap<string, TxGroup>): MigrationTransaction[] {
  const transactions: MigrationTransaction[] = [];
  for (const g of groups.values()) {
    if (g.splits.length < 2) fail('UNBALANCED', 'Transaction "' + g.externalRef + '" (line ' + String(g.firstLine) + ') has fewer than 2 splits');
    let sum = 0n;
    for (const s of g.splits) sum += s.amountCents;
    if (sum !== 0n) fail('UNBALANCED', 'Transaction "' + g.externalRef + '" (line ' + String(g.firstLine) + ') is unbalanced by ' + sum.toString() + ' cents');
    transactions.push({ externalRef: g.externalRef, date: g.date, memo: g.memo, splits: g.splits });
  }
  return transactions;
}

function parseGroupedTransactions(source: MigrationSource, table: CsvTable): ParsedMigration {
  const groups = new Map<string, TxGroup>();
  const acctSeen = new Map<string, MigrationAccount>();
  const counter = { count: 0 };
  for (const row of table.rows) {
    const ext = extractTxRow(row, table.headerMap, counter);
    if (ext === null) continue;
    if (!acctSeen.has(ext.split.accountName)) {
      acctSeen.set(ext.split.accountName, { code: ext.acctCode, name: ext.split.accountName, sourceType: '', suggestedClass: suggestAccountClass('', ext.split.accountName, ext.acctCode) });
    }
    const existing = groups.get(ext.txId);
    if (existing) existing.splits.push(ext.split);
    else groups.set(ext.txId, { externalRef: ext.txId, date: ext.date, memo: ext.memo, splits: [ext.split], firstLine: row.line });
  }
  return { source, accounts: [...acctSeen.values()], transactions: finalizeGroups(groups), warnings: [], sanitizedFieldCount: counter.count };
}

function parseAutoCsv(source: MigrationSource, rawText: string, openingDate: string): ParsedMigration {
  const table = loadCsvTable(rawText);
  if (hasAnyHeader(table.headerMap, ['date', 'transaction date'])) return parseGroupedTransactions(source, table);
  if (hasAnyHeader(table.headerMap, [...TB_DEBIT_ALIASES, ...TB_CREDIT_ALIASES])) return buildTrialBalanceResult(source, table, openingDate);
  return parseCoaOnly(source, table);
}

/** Parses QuickBooks Online CSV (Chart of Accounts, Transaction Detail/GL, or Trial Balance). */
export function parseQboCsv(rawText: string, openingDate = '2026-01-01'): ParsedMigration {
  return parseAutoCsv('qbo-csv', rawText, openingDate);
}

/** Parses Xero CSV (Chart of Accounts, Account Transactions, or Trial Balance). */
export function parseXeroCsv(rawText: string, openingDate = '2026-01-01'): ParsedMigration {
  return parseAutoCsv('xero-csv', rawText, openingDate);
}

/** Parses Wave CSV (Account List or Accounting Transactions). */
export function parseWaveCsv(rawText: string, openingDate = '2026-01-01'): ParsedMigration {
  return parseAutoCsv('wave-csv', rawText, openingDate);
}

/** Parses Generic Trial Balance / Opening Balances CSV with strict zero-variance proof. */
export function parseTrialBalanceCsv(rawText: string, openingDate = '2026-01-01'): ParsedMigration {
  const table = loadCsvTable(rawText);
  if (!hasAnyHeader(table.headerMap, TB_DEBIT_ALIASES) || !hasAnyHeader(table.headerMap, TB_CREDIT_ALIASES)) {
    fail('INVALID_INPUT', 'Trial balance CSV requires debit and credit columns');
  }
  return buildTrialBalanceResult('trial-balance', table, openingDate);
}
