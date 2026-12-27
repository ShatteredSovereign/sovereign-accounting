/**
 * Deterministic QuickBooks Desktop IIF parser (!ACCNT and !TRNS/!SPL/!ENDTRNS).
 * Validates debits == credits per transaction in exact bigint cents (FM-023).
 */
import { fail } from '../core/errors.ts';
import {
  normalizeImportDate,
  parseMoneyCentsStrict,
  sanitizeImportText,
  suggestAccountClass,
} from './sanitize.ts';
import type {
  MigrationAccount,
  MigrationSplit,
  MigrationTransaction,
  ParsedMigration,
} from './types.ts';

interface ActiveTrns {
  externalRef: string;
  date: string;
  memo: string;
  splits: MigrationSplit[];
  startLine: number;
}

interface IifState {
  accntHdr: ReadonlyMap<string, number>;
  trnsHdr: ReadonlyMap<string, number>;
  splHdr: ReadonlyMap<string, number>;
  accounts: MigrationAccount[];
  transactions: MigrationTransaction[];
  warnings: string[];
  sanitizedFieldCount: number;
  active: ActiveTrns | null;
}

function indexHeader(cols: readonly string[]): ReadonlyMap<string, number> {
  const map = new Map<string, number>();
  for (let i = 1; i < cols.length; i++) {
    const k = (cols[i] ?? '').trim().toUpperCase();
    if (k !== '') map.set(k, i);
  }
  return map;
}

function getCol(cols: readonly string[], hdr: ReadonlyMap<string, number>, name: string): string {
  const idx = hdr.get(name);
  return idx === undefined ? '' : (cols[idx] ?? '').trim();
}

function cleanField(state: IifState, val: string): string {
  const r = sanitizeImportText(val);
  if (r.modified) state.sanitizedFieldCount++;
  return r.value;
}

function finalizeTrns(tx: ActiveTrns): MigrationTransaction {
  if (tx.splits.length < 2) {
    fail('UNBALANCED', 'IIF transaction at line ' + String(tx.startLine) + ' has fewer than 2 splits');
  }
  let sum = 0n;
  for (const s of tx.splits) sum += s.amountCents;
  if (sum !== 0n) {
    fail('UNBALANCED', 'IIF transaction at line ' + String(tx.startLine) + ' is unbalanced by ' + sum.toString() + ' cents');
  }
  return { externalRef: tx.externalRef, date: tx.date, memo: tx.memo, splits: tx.splits };
}

function handleAccntRow(state: IifState, cols: readonly string[]): void {
  const name = cleanField(state, getCol(cols, state.accntHdr, 'NAME'));
  const code = cleanField(state, getCol(cols, state.accntHdr, 'ACCNUM'));
  const sourceType = cleanField(state, getCol(cols, state.accntHdr, 'ACCNTTYPE'));
  if (name !== '') {
    state.accounts.push({ code, name, sourceType, suggestedClass: suggestAccountClass(sourceType, name, code) });
  }
}

function handleTrnsRow(state: IifState, cols: readonly string[], lineNo: number): void {
  if (state.active !== null) fail('INVALID_INPUT', 'Nested TRNS without ENDTRNS at line ' + String(lineNo));
  const date = normalizeImportDate(getCol(cols, state.trnsHdr, 'DATE'), 'IIF TRNS line ' + String(lineNo));
  const memo = cleanField(state, getCol(cols, state.trnsHdr, 'MEMO') || getCol(cols, state.trnsHdr, 'NAME') || 'IIF import');
  const acct = cleanField(state, getCol(cols, state.trnsHdr, 'ACCNT'));
  const amt = parseMoneyCentsStrict(getCol(cols, state.trnsHdr, 'AMOUNT'), 'IIF TRNS line ' + String(lineNo));
  const ref = cleanField(state, getCol(cols, state.trnsHdr, 'DOCNUM') || getCol(cols, state.trnsHdr, 'TRNSID') || 'iif-' + String(lineNo));
  if (acct === '') fail('INVALID_INPUT', 'Missing ACCNT on TRNS line ' + String(lineNo));
  state.active = { externalRef: ref, date, memo, splits: [{ accountName: acct, accountCode: '', amountCents: amt, memo }], startLine: lineNo };
}

function handleSplRow(state: IifState, cols: readonly string[], lineNo: number): void {
  if (state.active === null) fail('INVALID_INPUT', 'Orphan SPL without TRNS at line ' + String(lineNo));
  const acct = cleanField(state, getCol(cols, state.splHdr, 'ACCNT'));
  const amt = parseMoneyCentsStrict(getCol(cols, state.splHdr, 'AMOUNT'), 'IIF SPL line ' + String(lineNo));
  const memo = cleanField(state, getCol(cols, state.splHdr, 'MEMO') || state.active.memo);
  if (acct === '') fail('INVALID_INPUT', 'Missing ACCNT on SPL line ' + String(lineNo));
  state.active.splits.push({ accountName: acct, accountCode: '', amountCents: amt, memo });
}

function handleDataRow(state: IifState, tag: string, cols: readonly string[], lineNo: number): void {
  if (tag === 'ACCNT') { handleAccntRow(state, cols); return; }
  if (tag === 'TRNS') { handleTrnsRow(state, cols, lineNo); return; }
  if (tag === 'SPL') { handleSplRow(state, cols, lineNo); return; }
  if (tag === 'ENDTRNS') {
    if (state.active === null) { state.warnings.push('Ignored orphan ENDTRNS at line ' + String(lineNo)); return; }
    state.transactions.push(finalizeTrns(state.active));
    state.active = null;
  }
}

function handleHeaderTag(state: IifState, tag: string, cols: readonly string[]): boolean {
  if (tag === '!ACCNT') { state.accntHdr = indexHeader(cols); return true; }
  if (tag === '!TRNS') { state.trnsHdr = indexHeader(cols); return true; }
  if (tag === '!SPL') { state.splHdr = indexHeader(cols); return true; }
  return tag === '!ENDTRNS';
}

function processIifLine(state: IifState, rawLine: string, lineNo: number): void {
  if (rawLine.trim() === '') return;
  const cols = rawLine.split('\t');
  const tag = (cols[0] ?? '').trim().toUpperCase();
  if (!handleHeaderTag(state, tag, cols)) handleDataRow(state, tag, cols, lineNo);
}

/** Parses a QuickBooks Desktop IIF file into sanitized accounts and balanced transactions. */
export function parseQbdIif(rawText: string): ParsedMigration {
  const lines = rawText.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
  const state: IifState = {
    accntHdr: new Map(), trnsHdr: new Map(), splHdr: new Map(),
    accounts: [], transactions: [], warnings: [], sanitizedFieldCount: 0, active: null,
  };
  for (let i = 0; i < lines.length; i++) processIifLine(state, lines[i] ?? '', i + 1);
  if (state.active !== null) fail('INVALID_INPUT', 'Unterminated TRNS starting at line ' + String(state.active.startLine));
  return {
    source: 'qbo-iif',
    accounts: state.accounts,
    transactions: state.transactions,
    warnings: state.warnings,
    sanitizedFieldCount: state.sanitizedFieldCount,
  };
}
