/**
 * `sa entity-profile show|write` — canonical sovereign.entity-profile.v1 helpers.
 * Summaries always mask tax identifiers.
 */
import { resolve } from 'node:path';
import {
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
  const positional = args.find((item) => item !== 'show' && item !== 'write');
  if (positional !== undefined) return resolve(positional);
  throw new UsageError('Usage: sa entity-profile show|write --file PATH');
}

function actionOf(args: readonly string[]): string {
  const first = args[0] ?? 'show';
  return first === 'write' ? 'write' : 'show';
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

/** Runs `sa entity-profile` without opening the books. */
export function entityProfileNoBooksCommand(args: readonly string[], opts: Ctx['opts'], io: Io): number {
  const path = profilePath(args, opts);
  return actionOf(args) === 'write' ? writeProfile(path, opts, io) : showProfile(path, opts, io);
}
