/**
 * Optional property / class column on a bank or card CSV. Tags stay off the
 * journal until a person confirms them; they are stored on the close register.
 */
import { decodeText, normalizeCsvHeader, readCsv } from '../core/csv.ts';

const TAG_HEADERS = ['property tag', 'property', 'class', 'class tag', 'location', 'job'] as const;

/** Map of CSV physical line number to the property/class tag on that row. */
export function propertyTagsByLine(bytes: Buffer): ReadonlyMap<number, string> {
  const out = new Map<number, string>();
  let records;
  try {
    records = readCsv(decodeText(bytes).text);
  } catch {
    // intentional-fallback: a CSV that cannot be re-read simply has no property tags
    return out;
  }
  const header = records[0];
  if (header === undefined) return out;
  const names = header.fields.map(normalizeCsvHeader);
  const idx = names.findIndex((n) => (TAG_HEADERS as readonly string[]).includes(n));
  if (idx < 0) return out;
  for (const rec of records.slice(1)) {
    const tag = (rec.fields[idx] ?? '').trim();
    if (tag !== '') out.set(rec.line, tag);
  }
  return out;
}
