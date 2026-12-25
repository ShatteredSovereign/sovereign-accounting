/**
 * Deterministic untrusted-text scan for parsed bank/card CSV rows before they reach proposals or agents.
 */
import { scanUntrustedText } from '../security/sanitizer.ts';
import type { BankStatement } from './bank-csv/parse.ts';

const MAX_SECURITY_NOTES = 5;

/** Scan every parsed statement row for invisible Unicode and prompt-injection patterns. */
export function scanStatementRows(statement: BankStatement): string[] {
  const notes: string[] = [];
  let flaggedRows = 0;
  for (const row of statement.rows) {
    const combined = [row.description, row.quote ?? ''].join(' ');
    const res = scanUntrustedText(combined);
    if (!res.flagged) continue;
    flaggedRows += 1;
    if (notes.length < MAX_SECURITY_NOTES) {
      const kinds = [...new Set(res.findings.map((f) => f.kind))].join(', ');
      notes.push(`line ${row.line}: untrusted text flagged (${kinds}); review before approving`);
    }
  }
  if (flaggedRows > MAX_SECURITY_NOTES) {
    notes.push(`${flaggedRows - MAX_SECURITY_NOTES} additional row(s) had untrusted text flags`);
  }
  return notes;
}
