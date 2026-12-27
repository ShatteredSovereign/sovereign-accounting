/**
 * `sa license status|activate|deactivate` — offline SOV1 verification with the
 * embedded production Ed25519 public key. Zero network calls.
 */
import { resolve } from 'node:path';
import {
  activateLicenseKey,
  clearLicenseActivation,
  getActiveLicenseStatus,
  type ActiveLicenseStatus,
} from '../compliance/license-store.ts';
import { resolveUserDataDir } from '../ingestion/index.ts';
import { resolveRuntimeLicensePublicKey } from '../support/license-public-key.ts';
import { readLicenseKeyFile } from '../support/support-info.ts';
import { json, UsageError, type Ctx, type Io } from './context.ts';

function readOpt(opts: Ctx['opts'], key: string): string | undefined {
  const val = opts[key];
  return typeof val === 'string' && val.trim() !== '' ? val.trim() : undefined;
}

function licenseDataDir(opts: Ctx['opts']): string {
  const explicit = readOpt(opts, 'data-dir') ?? readOpt(opts, 'dir') ?? process.env['SOVEREIGN_DATA_DIR'];
  return resolveUserDataDir(explicit, process.cwd());
}

/** Resolves the verification key for local CLI and loopback UI callers. */
export function cliLicensePublicKey(publicKeyFile?: string, explicit?: string): string {
  return resolveRuntimeLicensePublicKey(
    explicit,
    publicKeyFile,
    process.env['SOVEREIGN_LICENSE_PUBLIC_KEY'],
  );
}

function publicKeyOf(opts: Ctx['opts']): string {
  return cliLicensePublicKey(readOpt(opts, 'public-key-file'));
}

function statusText(status: ActiveLicenseStatus): string {
  return [
    `status: ${status.status}`,
    `tier: ${status.tier}`,
    `licenseType: ${status.licenseType}`,
    `entitledThrough: ${status.entitledThrough ?? 'null'}`,
    `snapshotBranch: ${status.snapshotBranch ?? 'null'}`,
    `keyFingerprint: ${status.keyFingerprint ?? 'null'}`,
    `perpetualFallbackGuaranteed: ${String(status.perpetualFallbackGuaranteed)}`,
    `notice: ${status.notice}`,
  ].join('\n');
}

function printStatus(opts: Ctx['opts'], io: Io, status: ActiveLicenseStatus): number {
  io.out(opts.json ? json(status) : statusText(status));
  return status.status === 'tampered' ? 1 : 0;
}

function readActivateKey(args: readonly string[], opts: Ctx['opts']): string {
  const fromFlag = readOpt(opts, 'key');
  if (fromFlag !== undefined) return fromFlag;
  const keyFile = readOpt(opts, 'key-file');
  if (keyFile !== undefined) {
    const text = readLicenseKeyFile(resolve(keyFile));
    if (text === undefined || text === '') throw new UsageError('license activate --key-file could not be read');
    return text;
  }
  const positional = args[0]?.trim() ?? '';
  if (positional === '' || positional === 'activate') {
    throw new UsageError('Usage: sa license activate <key> | --key KEY | --key-file PATH');
  }
  return positional;
}

function actionOf(args: readonly string[]): string {
  return args[0] ?? 'status';
}

function activateArgs(args: readonly string[]): readonly string[] {
  return args[0] === 'activate' ? args.slice(1) : args;
}

/** Runs `sa license` without opening the books. */
export function licenseNoBooksCommand(args: readonly string[], opts: Ctx['opts'], io: Io): number {
  const action = actionOf(args);
  const dataDir = licenseDataDir(opts);
  const publicKey = publicKeyOf(opts);
  if (action === 'status') {
    return printStatus(opts, io, getActiveLicenseStatus(dataDir, publicKey, readOpt(opts, 'as-of')));
  }
  if (action === 'deactivate') {
    return printStatus(opts, io, clearLicenseActivation(dataDir));
  }
  if (action === 'activate') {
    activateLicenseKey(dataDir, readActivateKey(activateArgs(args), opts), publicKey);
    return printStatus(opts, io, getActiveLicenseStatus(dataDir, publicKey, readOpt(opts, 'as-of')));
  }
  throw new UsageError('Usage: sa license status | activate <key> | deactivate');
}
