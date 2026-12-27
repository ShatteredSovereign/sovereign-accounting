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
} from '../profile/index.ts';
import { json, UsageError, type Ctx, type Io } from './context.ts';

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

function initProfile(path: string, opts: Ctx['opts'], io: Io): number {
  const booksPath = resolve(readOpt(opts, 'books') ?? 'books.sqlite');
  const legalName = readOpt(opts, 'name');
  const entityType = readOpt(opts, 'entity-type');
  const ein = readOpt(opts, 'ein');
  const fiscalYearEnd = readOpt(opts, 'fiscal-year-end');
  const address = readOpt(opts, 'address');
  const profile = initEntityProfileFromBooks({
    booksPath,
    ...(legalName === undefined ? {} : { legalName }),
    ...(entityType === undefined ? {} : { entityType }),
    ...(ein === undefined ? {} : { ein }),
    ...(fiscalYearEnd === undefined ? {} : { fiscalYearEnd }),
    ...(address === undefined ? {} : { address }),
  });
  const saved = saveEntityProfile(path, profile);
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
