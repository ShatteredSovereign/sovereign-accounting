/**
 * Client books handoff: export a client's books in canonical schemaMajor 1 format, and import a
 * handoff produced by any v1.x release (older or newer) without forcing a file upgrade.
 */
import { buildCore } from './build.ts';
import { openEnvelope, sealEnvelope } from './envelope.ts';
import { parseExchangeJson, safeObject, setField, toPlainJson, viewAs } from './json.ts';
import { collectPreserved, readCore, warnStripped, warnUnknownAccounts } from './read.ts';
import { EXCHANGE_SCHEMA_MINOR, type ClientBooksHandoffInput, type ExchangeJson, type ImportedHandoff, type ImportHandoffOptions, type SovereignExchangeEnvelope } from './types.ts';

/** Exports a client's books as a canonical, integrity-sealed `client-books-handoff` envelope. */
export function exportClientBooksHandoff(input: ClientBooksHandoffInput): SovereignExchangeEnvelope {
  const core = buildCore({
    accounts: input.accounts,
    journalEntries: input.journalEntries,
    defaultSource: 'client',
    ...(input.priorYearLock === undefined ? {} : { priorYearLock: input.priorYearLock }),
  });
  const env = sealEnvelope(
    {
      schemaMinor: input.schemaMinor ?? EXCHANGE_SCHEMA_MINOR,
      producerVersion: input.producerVersion,
      kind: 'client-books-handoff',
      exportedAt: input.exportedAt,
      fiscalYear: input.fiscalYear,
      entityName: input.entityName,
      ...(input.producerApp === undefined ? {} : { producerApp: input.producerApp }),
      ...(input.extensions === undefined ? {} : { extensions: input.extensions }),
    },
    core,
  );
  return viewAs(env);
}

/** Imports a client books handoff of any schemaMinor with schemaMajor 1; refuses anything else. */
export function importClientBooksHandoff(rawJson: string, options: ImportHandoffOptions = {}): ImportedHandoff {
  const warnings: string[] = [];
  const parsed = parseExchangeJson(rawJson);
  warnStripped(parsed.strippedKeys, warnings);
  const env = openEnvelope(parsed.value, 'client-books-handoff', warnings);
  const read = readCore(env, warnings);
  warnUnknownAccounts(read.accounts, options.knownAccounts, warnings);
  const preserved = collectPreserved(env, warnings);
  return {
    envelope: viewAs(env),
    accounts: read.accounts,
    journalEntries: read.entries,
    trialBalance: read.trialBalance,
    priorYearLock: read.priorYearLock,
    compatibilityWarnings: warnings,
    preserved: toPlainJson(preserved) as Readonly<Record<string, ExchangeJson>>,
  };
}

/** Serializes an envelope as stable, human-readable JSON text (keys sorted) for writing to disk. */
export function serializeExchange(envelope: SovereignExchangeEnvelope): string {
  const sorted = sortKeys(viewAs(envelope));
  return JSON.stringify(sorted, null, 2) + '\n';
}

function sortKeys(value: ExchangeJson): ExchangeJson {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (typeof value !== 'object' || value === null) return value;
  const out = safeObject();
  for (const key of Object.keys(value).sort()) setField(out, key, sortKeys(value[key] as ExchangeJson));
  return out;
}
