/**
 * CLI subcommands for COA templates, SHA-256 verified portable backups/restores,
 * and Proforma / SALY rollforward packages (sovereign.proforma.v1).
 */
import { readFileSync } from 'node:fs';
import { migrateSchemaWithBackup } from '../core/schema-migrate.ts';
import { resolve } from 'node:path';
import {
  buildProformaPackage,
  createPortableBackup,
  importProformaCsv,
  restorePortableBackup,
  rollforwardSaly,
  verifyPortableBackup,
  verifyProformaIntegrity,
  type ProformaPackage,
} from '../firm/index.ts';
import {
  applyCoaTemplate,
  getCoaTemplate,
  listCoaTemplates,
  type CoaTemplateId,
  type WorkspaceTier,
} from '../templates/index.ts';
import { writeTextAtomic } from './atomicWriteCli.ts';
import { arg, json, money, need, opt, print, table, UsageError, type Ctx, type Io } from './context.ts';
export { licenseNoBooksCommand } from './licenseCli.ts';
export { ENTITY_PROFILE_HELP, entityProfileNoBooksCommand } from './entityProfileCli.ts';

const VALID_TIERS = new Set<string>(['personal', 'business', 'firm']);

function parseYear(raw: string | undefined, flag: string): number {
  const val = raw ?? String(new Date().getUTCFullYear());
  if (!/^[0-9]{4}$/.test(val)) throw new UsageError(`--${flag} must be a four-digit year`);
  return Number(val);
}

function parseTier(raw: string | undefined): WorkspaceTier {
  const t = raw ?? 'business';
  if (!VALID_TIERS.has(t)) throw new UsageError('--kind must be personal, business, or firm');
  return t as WorkspaceTier;
}

/** `sa templates list` — lists all built-in three-tier COA templates. */
export function templatesListCommand(c: Ctx): number {
  const all = listCoaTemplates();
  return print(c, all, () =>
    table(
      ['id', 'tier', 'name', 'accounts'],
      all.map((t) => [t.id, t.tier, t.label, String(t.accounts.length)]),
      [3],
    ),
  );
}

/** `sa templates apply <template-id> --as <handle>` — seeds COA accounts into Books. */
export function templatesApplyCommand(c: Ctx): number {
  const id = arg(c, 0, 'template id');
  const by = need(c, 'as', '<actor-handle>');
  getCoaTemplate(id);
  const res = applyCoaTemplate(c.books, id as CoaTemplateId, by);
  return print(
    c,
    res,
    () => `Applied template ${res.templateId}: added ${res.added.length}, skipped ${res.skipped.length}`,
  );
}

/** `sa migrate-schema --backup-dir <dir>`: explicit backup-and-migrate step for deferred schema migrations. */
export function migrateSchemaCommand(c: Ctx): number {
  const dir = resolve(need(c, 'backup-dir', '<backup-dir>'));
  const booksPath = resolve(c.opts.books);
  c.books.close();
  const report = migrateSchemaWithBackup(booksPath, dir);
  return print(
    c,
    report,
    () => `${report.migrated ? 'Applied' : 'No pending'} deferred schema migrations for ${report.books} (migrations ${report.appliedBefore.join(',')} -> ${report.appliedAfter.join(',')})\nBackup: ${report.backups.map((b: { backup: string }) => b.backup).join(', ')}`,
  );
}

/** `sa backup --out <dir>` — creates an atomic SHA-256 verified portable backup. */
export function backupCommand(c: Ctx): number {
  const outDir = resolve(need(c, 'out', '<backup-dir>'));
  const booksPath = resolve(c.opts.books);
  const manifest = createPortableBackup(booksPath, outDir);
  return print(
    c,
    manifest,
    () => `Backed up ${manifest.booksName} (${manifest.files.length} files) to ${outDir}\nmanifest sha256: ${manifest.manifestSha256}`,
  );
}

/** `sa verify-backup <dir>` — verifies every file's SHA-256 hash in a backup directory. */
export function verifyBackupNoBooks(args: readonly string[], opts: Ctx['opts'], io: Io): number {
  const dir = args[0];
  if (dir === undefined) throw new UsageError('missing <backup-dir>');
  const res = verifyPortableBackup(resolve(dir));
  const text = res.ok
    ? `OK: verified ${res.manifest?.files.length ?? 0} files (manifest ${res.manifest?.manifestSha256 ?? ''})`
    : `FAILED: ${res.problems.join('; ')}`;
  io.out(opts.json ? json(res) : text);
  return res.ok ? 0 : 1;
}

/** `sa restore <backup-dir> --out <target-dir>` — fail-closed restore after SHA-256 verification. */
export function restoreBackupNoBooks(args: readonly string[], opts: Ctx['opts'], io: Io): number {
  const dir = args[0];
  if (dir === undefined) throw new UsageError('missing <backup-dir>');
  const outRaw = opts['out'];
  if (typeof outRaw !== 'string') throw new UsageError('missing --out <target-dir>');
  const manifest = restorePortableBackup(resolve(dir), resolve(outRaw));
  const text = `Restored ${manifest.booksName} (${manifest.files.length} files) to ${resolve(outRaw)}`;
  io.out(opts.json ? json(manifest) : text);
  return 0;
}

/** `sa proforma export --entity <name> --tax-year <YYYY> [--out FILE]`. */
export function proformaExportCommand(c: Ctx): number {
  const status = c.books.status();
  const tb = c.books.trialBalance(opt(c, 'as-of') === undefined ? {} : { asOf: opt(c, 'as-of') as string });
  const priorYear = parseYear(opt(c, 'tax-year'), 'tax-year');
  const entity = opt(c, 'entity') ?? status.name;
  const pkg = buildProformaPackage({
    clientId: entity.toLowerCase().replace(/[^a-z0-9]+/g, '-'),
    clientName: entity,
    tier: parseTier(opt(c, 'kind')),
    priorYear,
    generatedAt: new Date().toISOString(),
    booksHeadHash: status.head.hash,
    accounts: tb.rows.map((r) => ({
      account: r.account,
      name: r.name,
      class: r.class,
      priorBalanceCents: r.balanceCents,
      fsGroup: r.class,
      taxLine: 'Unmapped',
      leadSheetRef: null,
    })),
    payerShells: [],
    recurringAjeTemplates: [],
    carryforwardSchedules: [],
    leadSheets: [],
  });
  const outPath = opt(c, 'out');
  const serialized = json(pkg);
  if (outPath !== undefined) {
    writeTextAtomic(resolve(outPath), `${serialized}\n`);
    return print(c, { written: resolve(outPath), accounts: pkg.accounts.length }, () =>
      `Wrote proforma package (${pkg.accounts.length} accounts) to ${resolve(outPath)}`,
    );
  }
  c.io.out(serialized);
  return 0;
}

/** `sa proforma import <csv-file> --entity <name> --tax-year <YYYY> [--out FILE]`. */
export function proformaImportNoBooks(args: readonly string[], opts: Ctx['opts'], io: Io): number {
  const csvPath = args[0];
  if (csvPath === undefined) throw new UsageError('missing <csv-file>');
  const entity = typeof opts['entity'] === 'string' ? opts['entity'] : 'Imported Entity';
  const priorYear = parseYear(typeof opts['tax-year'] === 'string' ? opts['tax-year'] : undefined, 'tax-year');
  const tier = parseTier(typeof opts['kind'] === 'string' ? opts['kind'] : undefined);
  const pkg = importProformaCsv(readFileSync(resolve(csvPath), 'utf8'), {
    clientId: entity.toLowerCase().replace(/[^a-z0-9]+/g, '-'),
    clientName: entity,
    tier,
    priorYear,
    generatedAt: new Date().toISOString(),
    booksHeadHash: 'imported-csv',
  });
  const serialized = json(pkg);
  const outPath = typeof opts['out'] === 'string' ? opts['out'] : undefined;
  if (outPath !== undefined) {
    writeTextAtomic(resolve(outPath), `${serialized}\n`);
    io.out(opts.json ? json({ written: resolve(outPath), accounts: pkg.accounts.length }) : `Imported ${pkg.accounts.length} proforma accounts to ${resolve(outPath)}`);
    return 0;
  }
  io.out(serialized);
  return 0;
}

/** `sa proforma rollforward <proforma.json> [--tax-year YYYY] [--as-of DATE]`. */
export function proformaRollforwardCommand(c: Ctx): number {
  const file = arg(c, 0, 'proforma.json');
  const pkg = JSON.parse(c.readFile(resolve(file))) as ProformaPackage;
  if (!verifyProformaIntegrity(pkg)) {
    throw new UsageError('proforma package failed integrity verification');
  }
  const asOf = opt(c, 'as-of');
  const tb = c.books.trialBalance(asOf === undefined ? {} : { asOf });
  const currentYear = parseYear(opt(c, 'tax-year') ?? String(pkg.priorYear + 1), 'tax-year');
  const report = rollforwardSaly(pkg, {
    currentYear,
    currentBalances: tb.rows.map((r) => ({
      account: r.account,
      name: r.name,
      class: r.class,
      balanceCents: r.balanceCents,
    })),
    receivedPayerIds: [],
  });
  return print(c, report, () =>
    table(
      ['account', 'name', 'PY (blue)', 'CY', 'variance', 'status'],
      report.rows.map((r) => [
        r.account,
        r.name,
        money(r.priorBalanceCents),
        money(r.currentBalanceCents),
        money(r.varianceCents),
        r.status,
      ]),
      [2, 3, 4],
    ),
  );
}
