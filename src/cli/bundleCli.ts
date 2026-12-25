/**
 * CLI commands `sa bundle --out <dir>` and `sa verify-bundle <dir>`.
 */
import { resolve } from 'node:path';
import { createAuditBundle, verifyAuditBundle } from '../bundle/index.ts';
import type { WorkspaceTier } from '../templates/index.ts';
import { json, need, opt, print, UsageError, type Ctx, type Io } from './context.ts';

const VALID_TIERS: ReadonlySet<string> = new Set(['personal', 'business', 'firm']);

function parseTaxYear(raw: string | undefined): number {
  const val = raw ?? String(new Date().getUTCFullYear());
  if (!/^[0-9]{4}$/.test(val)) throw new UsageError('--tax-year must be a four-digit year');
  return Number(val);
}

function parseTier(raw: string | undefined): WorkspaceTier {
  const t = raw ?? 'business';
  if (!VALID_TIERS.has(t)) throw new UsageError('--kind must be personal, business, or firm');
  return t as WorkspaceTier;
}

/** `sa bundle --out <dir> [--as-of DATE] [--tax-year YYYY] [--kind personal|business|firm]`. */
export function bundleCommand(c: Ctx): number {
  const outDir = resolve(need(c, 'out', '<bundle-dir>'));
  const asOf = opt(c, 'as-of');
  const taxYear = parseTaxYear(opt(c, 'tax-year'));
  const tier = parseTier(opt(c, 'kind'));
  const manifest = createAuditBundle(c.books, outDir, {
    ...(asOf === undefined ? {} : { asOf }),
    taxYear,
    tier,
  });
  return print(
    c,
    manifest,
    () =>
      `Created audit bundle for ${manifest.booksName} (${String(manifest.files.length)} files) in ${outDir}\nmanifest sha256: ${manifest.manifestSha256}`,
  );
}

/** `sa verify-bundle <dir>` — verifies every file SHA-256 and rejects extra/missing/symlinked files. */
export function verifyBundleNoBooks(args: readonly string[], opts: Ctx['opts'], io: Io): number {
  const dir = args[0];
  if (dir === undefined) throw new UsageError('missing <bundle-dir>');
  const res = verifyAuditBundle(resolve(dir));
  const text = res.ok
    ? `OK: verified ${String(res.verifiedFiles)} bundle files (manifest ${res.manifest?.manifestSha256 ?? ''})`
    : `FAILED: ${res.problems.join('; ')}`;
  io.out(opts.json ? json(res) : text);
  return res.ok ? 0 : 1;
}
