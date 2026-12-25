/**
 * P4 Accountant Audit Bundle creator (sovereign.audit-bundle.v1).
 */
import { basename, resolve } from 'node:path';
import type { Books } from '../core/books.ts';
import { fail } from '../core/errors.ts';
import { sha256, toHex } from '../core/hash.ts';
import { buildStaticViewerHtml } from '../viewer/static-site.ts';
import { exportBooksXlsx } from '../xlsx/workbook.ts';
import { renderBookkeepingArtifacts, renderContractArtifacts, renderSignoffsJson } from './artifacts.ts';
import { ensureSafeBundleRoot, readFileNoSymlink, writeBundleFileAtomic } from './fs-safe.ts';
import { computeManifestDigest, MANIFEST_FILENAME } from './manifest.ts';
import {
  AUDIT_BUNDLE_SCHEMA_VERSION,
  type AuditBundleManifest,
  type BundleFileCategory,
  type BundleManifestFile,
  type CreateAuditBundleOptions,
} from './types.ts';

const TEXT_ENCODER = new TextEncoder();

interface BundleContext {
  readonly books: Books;
  readonly realRoot: string;
  readonly taxYear: number;
  readonly tier: 'personal' | 'business' | 'firm';
  readonly generatedAt: string;
  readonly asOf: string | undefined;
  readonly entries: BundleManifestFile[];
}

function sanitizeSourceFilename(raw: string): string {
  const base = basename(raw).replace(/[^a-zA-Z0-9._-]/g, '_');
  return base === '' || base === '.' || base === '..' ? 'source.bin' : base;
}

function recordFile(
  ctx: BundleContext,
  spec: { readonly path: string; readonly category: BundleFileCategory; readonly readOnly?: boolean },
  bytes: Uint8Array,
): void {
  writeBundleFileAtomic(ctx.realRoot, spec.path, bytes, spec.readOnly === true);
  ctx.entries.push({
    path: spec.path,
    sha256: toHex(sha256(bytes)),
    bytes: bytes.byteLength,
    category: spec.category,
  });
}

function buildReadmeText(booksName: string, headHash: string, taxYear: number): string {
  return [
    `Sovereign Accounting — Accountant Audit Bundle (${AUDIT_BUNDLE_SCHEMA_VERSION})`,
    `Books: ${booksName}`,
    `Tax Year: ${String(taxYear)}`,
    `Ledger Head SHA-256: ${headHash}`,
    '',
    'Contents:',
    '  viewer/index.html             Offline read-only HTML viewer with clickable citations',
    '  workbook/books.xlsx           OOXML workbook (Trial Balance, Entries, hidden _sa_meta)',
    '  exports/                      Bookkeeping exports (QBD IIF, QBO, Xero, Wave, FreshBooks CSV)',
    '  contracts/tax-handoff.v1.json Canonical sovereign.tax-handoff.v1 contract',
    '  contracts/proforma.v1.json    Canonical sovereign.proforma.v1 SALY rollforward package',
    '  signoffs/signoffs.json        Ed25519 human sign-off certificates and actor public keys',
    '  sources/                      Read-only original source documents verified by SHA-256',
    '  MANIFEST.json                 Tamper-evident SHA-256 manifest (verify with: sa verify-bundle <dir>)',
    '',
  ].join('\n');
}

function copyReadOnlySources(ctx: BundleContext): void {
  for (const src of ctx.books.sources()) {
    const srcAbs = resolve(ctx.books.dir, src.storedPath);
    const bytes = readFileNoSymlink(srcAbs);
    if (toHex(sha256(bytes)) !== src.sha256) {
      fail('CONFLICT', `source document ${src.displayNo} failed SHA-256 check before bundling`);
    }
    const rel = `sources/${src.displayNo}-${sanitizeSourceFilename(src.originalName)}`;
    recordFile(ctx, { path: rel, category: 'source', readOnly: true }, bytes);
  }
}

function writeAllBundleArtifacts(ctx: BundleContext, booksName: string, headHash: string): void {
  const viewerOpts = ctx.asOf === undefined ? {} : { asOf: ctx.asOf };
  recordFile(ctx, { path: 'README.txt', category: 'readme' }, TEXT_ENCODER.encode(buildReadmeText(booksName, headHash, ctx.taxYear)));
  recordFile(ctx, { path: 'viewer/index.html', category: 'viewer' }, TEXT_ENCODER.encode(buildStaticViewerHtml(ctx.books, viewerOpts)));
  recordFile(ctx, { path: 'workbook/books.xlsx', category: 'xlsx' }, exportBooksXlsx(ctx.books, { ...viewerOpts, exportedAt: ctx.generatedAt }));
  for (const item of renderBookkeepingArtifacts(ctx.books, ctx.asOf)) {
    recordFile(ctx, { path: item.path, category: 'export' }, TEXT_ENCODER.encode(item.content));
  }
  const contracts = renderContractArtifacts(ctx);
  recordFile(ctx, { path: 'contracts/tax-handoff.v1.json', category: 'tax-handoff' }, TEXT_ENCODER.encode(contracts.taxHandoffJson));
  recordFile(ctx, { path: 'contracts/proforma.v1.json', category: 'proforma' }, TEXT_ENCODER.encode(contracts.proformaJson));
  recordFile(ctx, { path: 'signoffs/signoffs.json', category: 'signoffs' }, TEXT_ENCODER.encode(renderSignoffsJson(ctx.books)));
  copyReadOnlySources(ctx);
}

/**
 * Creates a self-contained, offline-browsable, tamper-evident accountant audit bundle.
 * Verifies the books hash chain first and writes MANIFEST.json atomically last (FM-006).
 */
export function createAuditBundle(
  books: Books,
  outDir: string,
  options: CreateAuditBundleOptions = {},
): AuditBundleManifest {
  const verify = books.verify();
  if (!verify.ok) {
    fail('CONFLICT', `refusing to bundle unverified books: ${JSON.stringify(verify.problems)}`);
  }
  const status = books.status();
  const ctx: BundleContext = {
    books,
    realRoot: ensureSafeBundleRoot(outDir),
    taxYear: options.taxYear ?? new Date().getUTCFullYear(),
    tier: options.tier ?? 'business',
    generatedAt: options.generatedAt ?? new Date().toISOString(),
    asOf: options.asOf,
    entries: [],
  };
  writeAllBundleArtifacts(ctx, status.name, status.head.hash);
  const body: Omit<AuditBundleManifest, 'manifestSha256'> = {
    schemaVersion: AUDIT_BUNDLE_SCHEMA_VERSION,
    booksName: status.name,
    headHash: status.head.hash,
    taxYear: ctx.taxYear,
    tier: ctx.tier,
    generatedAt: ctx.generatedAt,
    booksVerified: true,
    files: [...ctx.entries].sort((a, b) => a.path.localeCompare(b.path)),
  };
  const manifest: AuditBundleManifest = { ...body, manifestSha256: computeManifestDigest(body) };
  writeBundleFileAtomic(ctx.realRoot, MANIFEST_FILENAME, TEXT_ENCODER.encode(JSON.stringify(manifest, null, 2)));
  return manifest;
}
