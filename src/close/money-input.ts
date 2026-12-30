/**
 * Dollar text from a CPA form into bigint cents. Commas and a leading $ are
 * accepted here, then parseMoney does the exact conversion. No floats.
 */
import { parseBankAmount } from '../intake/bank-csv/amount.ts';
import { fail } from '../core/errors.ts';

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
