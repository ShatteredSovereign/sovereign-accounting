/**
 * CLI handlers for Portable Ed25519 Preparer Cryptographic Sign-Off:
 *   sa sign keygen | rotate | record | verify
 */
import { createHash } from 'node:crypto';
import { join, resolve } from 'node:path';
import {
  VALID_MILESTONE_TYPES,
  appendSignOffRecord,
  generatePreparerKeyfile,
  loadPreparerKeyfile,
  loadSignOffLedger,
  registerPreparerKey,
  rotateLedgerPreparerKey,
  rotatePreparerKey,
  savePreparerKeyfile,
  saveSignOffLedger,
  verifySignOffChain,
  type MilestoneType,
} from '../signing/index.ts';
import { UsageError, json, type Ctx, type Io } from './context.ts';

function strOpt(opts: Ctx['opts'], key: string): string {
  const v = opts[key];
  return typeof v === 'string' ? v.trim() : '';
}

function needOpt(opts: Ctx['opts'], key: string, hint: string): string {
  const v = strOpt(opts, key);
  if (v.length === 0) throw new UsageError(`missing --${key} ${hint}`);
  return v;
}

function resolveSigningPaths(opts: Ctx['opts']): { dataDir: string; ledgerPath: string } {
  const dataDir = resolve(strOpt(opts, 'data-dir') || strOpt(opts, 'dir') || '.');
  const ledgerPath = join(dataDir, 'signoff-ledger.json');
  return { dataDir, ledgerPath };
}

/** Handles `sa sign keygen`. */
export function signKeygenNoBooks(_args: readonly string[], opts: Ctx['opts'], io: Io): number {
  const preparerId = needOpt(opts, 'as', '<preparer-id>');
  const preparerName = strOpt(opts, 'name') || preparerId;
  const passphrase = needOpt(opts, 'passphrase', '<passphrase>');
  const ptin = strOpt(opts, 'ptin');
  const { dataDir, ledgerPath } = resolveSigningPaths(opts);
  const keyOut = strOpt(opts, 'out') || join(dataDir, 'keys', `${preparerId}.key.json`);

  const generated = generatePreparerKeyfile({
    preparerId,
    preparerName,
    passphrase,
    ...(ptin ? { ptinOrLast4: ptin } : {}),
  });
  savePreparerKeyfile(keyOut, generated.keyfile);
  const ledger = registerPreparerKey(loadSignOffLedger(ledgerPath), generated.keyfile);
  saveSignOffLedger(ledgerPath, ledger);

  io.out(opts.json ? json({ keyfilePath: resolve(keyOut), ledgerPath, key: generated.summary }) : `Generated key ${generated.summary.keyId} at ${resolve(keyOut)}`);
  return 0;
}

/** Handles `sa sign rotate`. */
export function signRotateNoBooks(_args: readonly string[], opts: Ctx['opts'], io: Io): number {
  const previousKeyId = needOpt(opts, 'previous-key', '<keyId>');
  const preparerId = needOpt(opts, 'as', '<preparer-id>');
  const preparerName = strOpt(opts, 'name') || preparerId;
  const newPassphrase = needOpt(opts, 'passphrase', '<new-passphrase>');
  const reason = strOpt(opts, 'reason') || 'key rotation';
  const { dataDir, ledgerPath } = resolveSigningPaths(opts);
  const keyOut = strOpt(opts, 'out') || join(dataDir, 'keys', `${preparerId}-rotated.key.json`);
  const prevKeyPath = strOpt(opts, 'key');
  const prevPass = strOpt(opts, 'previous-passphrase');

  const rotated = rotatePreparerKey({
    previousKeyId,
    preparerId,
    preparerName,
    newPassphrase,
    ...(prevKeyPath ? { previousKeyfile: loadPreparerKeyfile(prevKeyPath), previousPassphrase: prevPass } : {}),
  });
  savePreparerKeyfile(keyOut, rotated.keyfile);
  const ledger = rotateLedgerPreparerKey(loadSignOffLedger(ledgerPath), {
    newKey: rotated.keyfile,
    reason,
  });
  saveSignOffLedger(ledgerPath, ledger);

  io.out(
    opts.json
      ? json({ keyfilePath: resolve(keyOut), ledgerPath, key: rotated.summary })
      : `Rotated ${previousKeyId} -> ${rotated.summary.keyId}`,
  );
  return 0;
}

/** Handles `sa sign record`. */
export function signRecordNoBooks(_args: readonly string[], opts: Ctx['opts'], io: Io): number {
  const keyPath = needOpt(opts, 'key', '<keyfile.json>');
  const passphrase = needOpt(opts, 'passphrase', '<passphrase>');
  const milestoneRaw = needOpt(opts, 'milestone', '<milestoneType>');
  if (!VALID_MILESTONE_TYPES.has(milestoneRaw)) {
    throw new UsageError(`invalid --milestone "${milestoneRaw}"`);
  }
  const clientUuid = needOpt(opts, 'client', '<clientUuid>');
  const targetLabel = strOpt(opts, 'target') || milestoneRaw;
  const explicitHash = strOpt(opts, 'target-sha256');
  const targetSha256 = explicitHash || createHash('sha256').update(`${clientUuid}:${targetLabel}`, 'utf8').digest('hex');
  const note = strOpt(opts, 'statement') || strOpt(opts, 'note') || `Approved ${milestoneRaw} (${targetLabel})`;
  const { ledgerPath } = resolveSigningPaths(opts);

  const keyfile = loadPreparerKeyfile(keyPath);
  const result = appendSignOffRecord(loadSignOffLedger(ledgerPath), {
    keyfile,
    passphrase,
    milestoneType: milestoneRaw as MilestoneType,
    clientUuid,
    targetSha256,
    note,
    ...(strOpt(opts, 'period') ? { period: strOpt(opts, 'period') } : {}),
  });
  saveSignOffLedger(ledgerPath, result.ledger);

  io.out(opts.json ? json({ ledgerPath, record: result.record }) : `Recorded sign-off ${result.record.recordId} (${result.record.milestoneType}) hash=${result.record.recordHash.slice(0, 16)}`);
  return 0;
}

/** Handles `sa sign verify`. */
export function signVerifyNoBooks(_args: readonly string[], opts: Ctx['opts'], io: Io): number {
  const { ledgerPath } = resolveSigningPaths(opts);
  const ledger = loadSignOffLedger(ledgerPath);
  const verification = verifySignOffChain(ledger);
  io.out(
    opts.json
      ? json({ ledgerPath, verification })
      : verification.valid
        ? `OK: ${String(verification.recordCount)} sign-off record(s), ${String(verification.keyCount)} key(s) verified.`
        : `FAILED: ${String(verification.issues.length)} issue(s): ${verification.issues.map((i) => i.message).join('; ')}`,
  );
  return verification.valid ? 0 : 1;
}
