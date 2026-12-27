/**
 * `sa entity-profile show|write|init` — canonical sovereign.entity-profile.v1 helpers.
 * Summaries always mask tax identifiers.
 */
import { resolve } from 'node:path';
import {
  initEntityProfileFromBooks,
  maskEntityProfile,
  readEntityProfileFile,
  saveEntityProfile,
  type EntityProfileInitInput,
} from '../profile/index.ts';
import { json, UsageError, type Ctx, type Io } from './context.ts';

/** Help text for `sa entity-profile --help`. */
export const ENTITY_PROFILE_HELP = `sa entity-profile show|write|init — canonical sovereign.entity-profile.v1 helpers

  sa entity-profile init --file PATH --books FILE
      [--legal-name NAME] [--name NAME] [--entity-type TYPE] [--ein EIN]
      [--fiscal-year-end MM-DD] [--address "STREET, CITY, ST ZIP"]
      [--street STREET] [--city CITY] [--state ST] [--zip ZIP]
      [--phone PHONE] [--email EMAIL] [--out PATH]
  sa entity-profile show --file PATH [--json]
  sa entity-profile write --file PATH [--from PATH] [--out PATH]

init infers entityType from the books (s_corp, partnership, c_corp, llc, sole_prop)
when --entity-type is omitted. --ein is stored as taxIds.ein. --address strings such as
"128 Oliver St, Lake Charles, LA 70607" are written as a structured address object.
Tax IDs are masked on show.
`;

function readOpt(opts: Ctx['opts'], key: string): string | undefined {
  const val = opts[key];
  return typeof val === 'string' && val.trim() !== '' ? val.trim() : undefined;
}

function profilePath(args: readonly string[], opts: Ctx['opts']): string {
  const flagged = readOpt(opts, 'file') ?? readOpt(opts, 'out');
  if (flagged !== undefined) return resolve(flagged);
  const positional = args.find((item) => item !== 'show' && item !== 'write' && item !== 'init');
  if (positional !== undefined) return resolve(positional);
  throw new UsageError('Usage: sa entity-profile show|write|init --file PATH');
}

function actionOf(args: readonly string[]): string {
  const first = args[0] ?? 'show';
  if (first === 'write' || first === 'init') return first;
  return 'show';
}

function showProfile(path: string, opts: Ctx['opts'], io: Io): number {
  const masked = maskEntityProfile(readEntityProfileFile(path));
  io.out(opts.json ? json(masked) : json(masked));
  return 0;
}

function writeProfile(path: string, opts: Ctx['opts'], io: Io): number {
  const source = readOpt(opts, 'from') ?? path;
  const raw = readEntityProfileFile(resolve(source));
  const saved = saveEntityProfile(path, raw);
  io.out(opts.json ? json(maskEntityProfile(saved)) : `Wrote entity-profile ${saved.entityId}`);
  return 0;
}

function optionalField<K extends keyof EntityProfileInitInput>(
  key: K,
  value: string | undefined,
): Pick<EntityProfileInitInput, K> | Record<string, never> {
  return value === undefined ? {} : { [key]: value } as Pick<EntityProfileInitInput, K>;
}

function initInputFromOpts(opts: Ctx['opts']): EntityProfileInitInput {
  return {
    booksPath: resolve(readOpt(opts, 'books') ?? 'books.sqlite'),
    ...optionalField('legalName', readOpt(opts, 'legal-name') ?? readOpt(opts, 'name')),
    ...optionalField('entityType', readOpt(opts, 'entity-type')),
    ...optionalField('ein', readOpt(opts, 'ein')),
    ...optionalField('fiscalYearEnd', readOpt(opts, 'fiscal-year-end')),
    ...optionalField('address', readOpt(opts, 'address')),
    ...optionalField('street', readOpt(opts, 'street')),
    ...optionalField('city', readOpt(opts, 'city')),
    ...optionalField('state', readOpt(opts, 'state')),
    ...optionalField('zip', readOpt(opts, 'zip')),
    ...optionalField('phone', readOpt(opts, 'phone')),
    ...optionalField('email', readOpt(opts, 'email')),
  };
}

function initProfile(path: string, opts: Ctx['opts'], io: Io): number {
  const saved = saveEntityProfile(path, initEntityProfileFromBooks(initInputFromOpts(opts)));
  io.out(opts.json ? json(maskEntityProfile(saved)) : `Initialized entity-profile ${saved.entityId}`);
  return 0;
}

/** Runs `sa entity-profile` without opening the books through the default CLI books path. */
export function entityProfileNoBooksCommand(args: readonly string[], opts: Ctx['opts'], io: Io): number {
  const path = profilePath(args, opts);
  const action = actionOf(args);
  if (action === 'write') return writeProfile(path, opts, io);
  if (action === 'init') return initProfile(path, opts, io);
  return showProfile(path, opts, io);
}
