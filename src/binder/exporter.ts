/**
 * One-Click Engagement Binder Exporter: orchestrates multi-tab .xlsx, indexed print-ready
 * binder.html, cleanly named YYYY-MM_*.csv files, and deterministic SHA-256 manifest (FM-006, FM-008, FM-010).
 */
import { randomBytes } from 'node:crypto';
import { closeSync, existsSync, fsyncSync, openSync, renameSync, unlinkSync, writeSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fail } from '../core/errors.ts';
import { buildBalanceSheet, buildIncomeStatement } from '../core/financial-statements.ts';
import { sha256, toHex } from '../core/hash.ts';
import { ensureSafeDir, writeJsonAtomic, writeTextAtomic } from '../modules/fs-atomic.ts';
import { loadSignOffLedger, VALID_MILESTONE_TYPES } from '../signing/index.ts';
import {
  buildBalanceSheetCsv,
  buildGeneralLedgerCsv,
  buildIncomeStatementCsv,
  buildTrialBalanceCsv,
} from './csv-builder.ts';
import { buildBinderHtml } from './html-builder.ts';
import {
  BINDER_MANIFEST_SCHEMA,
  type BinderExportInput,
  type BinderExportManifest,
  type BinderExportResult,
  type BinderFileEntry,
  type BinderPresetId,
  type BinderPresetInfo,
  type BinderReportBundle,
  type BinderSignOffStamp,
} from './types.ts';
import { buildBinderWorkbookBytes } from './xlsx-builder.ts';

const MAX_PERIOD_PREFIX_LEN = 32;

const PRESETS: ReadonlyMap<BinderPresetId, BinderPresetInfo> = new Map([
  [
    'monthly_close',
    {
      id: 'monthly_close',
      label: 'Monthly Close',
      description: 'Trial Balance, Balance Sheet, Income Statement, General Ledger, and tie-out summary.',
      includedReports: ['Trial Balance', 'Balance Sheet', 'Income Statement', 'General Ledger'],
    },
  ],
  [
    'year_end_review',
    {
      id: 'year_end_review',
      label: 'Year-End Review',
      description: 'Full year-end financial package with tie-out summary and Ed25519 sign-off stamps.',
      includedReports: ['Tie-Out Summary', 'Trial Balance', 'Balance Sheet', 'Income Statement', 'General Ledger', 'Sign-Offs'],
    },
  ],
  [
    'tax_workpaper_pack',
    {
      id: 'tax_workpaper_pack',
      label: 'Tax Workpaper Pack',
      description: 'Tax-ready workpaper pack with Trial Balance, financial statements, GL detail, and preparer sign-offs.',
      includedReports: ['Trial Balance', 'Balance Sheet', 'Income Statement', 'General Ledger', 'Tax Sign-Offs'],
    },
  ],
  [
    'custom_group',
    {
      id: 'custom_group',
      label: 'Custom Memorized Group',
      description: 'User-defined memorized report group exported as a unified workpaper binder.',
      includedReports: ['Trial Balance', 'Balance Sheet', 'Income Statement', 'General Ledger'],
    },
  ],
]);

/** Lists all built-in engagement binder export presets. */
export function listBinderPresets(): readonly BinderPresetInfo[] {
  return [...PRESETS.values()];
}

/** Returns true if value is a recognized BinderPresetId. */
export function isBinderPresetId(value: string): value is BinderPresetId {
  return PRESETS.has(value as BinderPresetId);
}

function stripEdgeDashes(text: string): string {
  let start = 0;
  let end = text.length;
  while (start < end && text[start] === '-') start += 1;
  while (end > start && text[end - 1] === '-') end -= 1;
  return text.slice(start, end);
}

/** Sanitizes a period label (e.g. 2026-12) into a Windows-safe filename prefix. */
export function sanitizePeriodPrefix(periodLabel: string): string {
  const trimmed = periodLabel.trim();
  if (trimmed.length === 0 || trimmed.length > MAX_PERIOD_PREFIX_LEN) {
    fail('INVALID_INPUT', `Invalid periodLabel for binder export: ${periodLabel}`);
  }
  const cleaned = stripEdgeDashes(trimmed.replace(/[^A-Za-z0-9_-]+/g, '-'));
  if (cleaned.length === 0) {
    fail('INVALID_INPUT', `Invalid periodLabel for binder export: ${periodLabel}`);
  }
  return cleaned;
}

function writeBytesAtomic(filePath: string, bytes: Uint8Array): void {
  const tmpPath = `${filePath}.${randomBytes(6).toString('hex')}.tmp`;
  const fd = openSync(tmpPath, 'wx', 0o600);
  try {
    writeSync(fd, bytes);
    fsyncSync(fd);
  } catch (err) {
    closeSync(fd);
    unlinkSync(tmpPath);
    throw err;
  }
  closeSync(fd);
  renameSync(tmpPath, filePath);
}

function collectSignOffStamps(signOffLedgerPath: string | undefined): readonly BinderSignOffStamp[] {
  if (!signOffLedgerPath || !existsSync(signOffLedgerPath)) return [];
  const ledger = loadSignOffLedger(signOffLedgerPath);
  return [...VALID_MILESTONE_TYPES].map((milestone) => {
    const rec = [...ledger.records].reverse().find((r) => r.milestoneType === milestone);
    if (!rec) {
      return { milestone, signed: false, signerName: '', signedAt: '', keyId: '' };
    }
    return {
      milestone,
      signed: true,
      signerName: rec.preparerName,
      signedAt: rec.signedAt,
      keyId: rec.keyId,
    };
  });
}

function hashFileEntry(relativePath: string, kind: BinderFileEntry['kind'], bytes: Uint8Array): BinderFileEntry {
  return {
    relativePath,
    kind,
    bytes: bytes.byteLength,
    sha256: toHex(sha256(bytes)),
  };
}

function buildReportBundle(input: BinderExportInput, presetInfo: BinderPresetInfo): BinderReportBundle {
  const tb = input.books.trialBalance(input.asOf ? { asOf: input.asOf } : {});
  const presetLabel = input.preset === 'custom_group' && input.customGroupName
    ? input.customGroupName
    : presetInfo.label;
  return {
    clientId: input.clientId,
    clientName: input.clientName,
    periodLabel: input.periodLabel,
    preset: input.preset,
    presetLabel,
    basis: input.basis ?? 'accrual',
    exportedAt: input.exportedAt ?? new Date().toISOString(),
    tb,
    bs: buildBalanceSheet(tb),
    pnl: buildIncomeStatement(tb),
    gl: input.books.generalLedger(input.asOf ? { to: input.asOf } : {}),
    signOffStamps: collectSignOffStamps(input.signOffLedgerPath),
  };
}

function writeBinderCsvFiles(
  outDir: string,
  periodPrefix: string,
  bundle: BinderReportBundle,
): { readonly csvPaths: readonly string[]; readonly entries: readonly BinderFileEntry[] } {
  const specs = [
    { name: `${periodPrefix}_Trial-Balance.csv`, text: buildTrialBalanceCsv(bundle) },
    { name: `${periodPrefix}_Balance-Sheet.csv`, text: buildBalanceSheetCsv(bundle) },
    { name: `${periodPrefix}_Income-Statement.csv`, text: buildIncomeStatementCsv(bundle) },
    { name: `${periodPrefix}_General-Ledger.csv`, text: buildGeneralLedgerCsv(bundle) },
  ];
  const csvPaths: string[] = [];
  const entries: BinderFileEntry[] = [];
  for (const spec of specs) {
    const filePath = join(outDir, spec.name);
    writeTextAtomic(filePath, spec.text);
    csvPaths.push(filePath);
    entries.push(hashFileEntry(spec.name, 'csv', Buffer.from(spec.text, 'utf8')));
  }
  return { csvPaths, entries };
}

/**
 * Exports a complete Engagement Binder (multi-tab .xlsx, indexed print-ready binder.html,
 * cleanly named YYYY-MM_*.csv files, and deterministic SHA-256 binder-manifest.json).
 */
export function exportEngagementBinder(input: BinderExportInput): BinderExportResult {
  const presetInfo = PRESETS.get(input.preset);
  if (!presetInfo) fail('INVALID_INPUT', `Unknown binder preset: ${input.preset}`);
  const periodPrefix = sanitizePeriodPrefix(input.periodLabel);
  const outDir = resolve(input.outDir);
  ensureSafeDir(outDir);

  const bundle = buildReportBundle(input, presetInfo);
  const workbookName = `${periodPrefix}_Engagement-Binder.xlsx`;
  const workbookPath = join(outDir, workbookName);
  const workbookBytes = buildBinderWorkbookBytes(bundle);
  writeBytesAtomic(workbookPath, workbookBytes);

  const htmlBinderPath = join(outDir, 'binder.html');
  const htmlText = buildBinderHtml(bundle);
  writeTextAtomic(htmlBinderPath, htmlText);

  const csvOut = writeBinderCsvFiles(outDir, periodPrefix, bundle);
  const fileEntries: BinderFileEntry[] = [
    hashFileEntry(workbookName, 'xlsx', workbookBytes),
    hashFileEntry('binder.html', 'html', Buffer.from(htmlText, 'utf8')),
    ...csvOut.entries,
  ].sort((a, b) => a.relativePath.localeCompare(b.relativePath));

  const manifest = buildManifest(bundle, fileEntries);
  const manifestPath = join(outDir, 'binder-manifest.json');
  writeJsonAtomic(manifestPath, manifest);
  return { outDir, workbookPath, htmlBinderPath, manifestPath, csvPaths: csvOut.csvPaths, manifest };
}

function buildManifest(bundle: BinderReportBundle, files: readonly BinderFileEntry[]): BinderExportManifest {
  return {
    schemaVersion: BINDER_MANIFEST_SCHEMA,
    clientId: bundle.clientId,
    clientName: bundle.clientName,
    periodLabel: bundle.periodLabel,
    preset: bundle.preset,
    presetLabel: bundle.presetLabel,
    basis: bundle.basis,
    exportedAt: bundle.exportedAt,
    balanced: bundle.tb.balanced,
    totalDebitCents: bundle.tb.totalDebitCents.toString(),
    totalCreditCents: bundle.tb.totalCreditCents.toString(),
    netIncomeCents: bundle.pnl.netIncomeCents.toString(),
    signOffStamps: bundle.signOffStamps,
    files,
  };
}
