/**
 * Deterministic legacy path classification (tax year, client slug, entity type, document category)
 * and newest-years-first priority sorting.
 */
import { fail } from '../core/errors.ts';
import type { IngestionLimits } from './types.ts';

const YEAR_REGEX = /(?:^|[^0-9])(199[0-9]|20[0-3][0-9])(?:[^0-9]|$)/g;

const ENTITY_PATTERNS: readonly (readonly [RegExp, string])[] = [
  [/1120[-_ ]?s/i, '1120S'],
  [/1065/i, '1065'],
  [/1120(?![-_ ]?s)/i, '1120'],
  [/1040/i, '1040'],
  [/\b990\b/i, '990'],
  [/sched(?:ule)?[-_ ]?c/i, 'schedule-c'],
];

const SKIP_INGEST_EXTS: ReadonlySet<string> = new Set([
  '.mp4', '.webm', '.mov', '.avi', '.mkv', '.mp3', '.wav',
]);

const GENERIC_FOLDER_SLUG = /^(screenshots?|videos?|exports?|tmp|temp|downloads?|media|recordings?|audio)(-[a-z0-9]+)*$/;

const CATEGORY_PATTERNS: readonly (readonly [RegExp, string])[] = [
  [/tax|return|1040|1120|1065|k-?1|w-?2|1099/i, 'tax-return'],
  [/payroll|941|940|paystub/i, 'payroll'],
  [/bank|statement|ofx|qbo|checking|savings/i, 'bank-statement'],
  [/fixed[-_ ]?asset|depreciation|macrs|4562/i, 'fixed-assets'],
  [/ledger|trial[-_ ]?balance|gl|iif|journal/i, 'ledger'],
  [/workpaper|binder|wp|tieout/i, 'workpaper'],
  [/receipt|invoice|bill/i, 'receipt'],
];

/** Extracts the most recent plausible tax year (1990-2039) from a relative path. */
export function extractTaxYear(logicalPath: string): number | null {
  let latest: number | null = null;
  for (const match of logicalPath.matchAll(YEAR_REGEX)) {
    const year = Number.parseInt(match[1] ?? '', 10);
    if (Number.isInteger(year) && (latest === null || year > latest)) {
      latest = year;
    }
  }
  return latest;
}

/** Extracts a tax year from document text, including ISO dates such as 2025-03-01. */
export function extractTaxYearFromText(text: string): number | null {
  const trimmed = text.trim();
  return trimmed === '' ? null : extractTaxYear(trimmed);
}

/** Prefers a year in the path or filename, then a year found in extracted document text. */
export function resolveDocumentTaxYear(logicalPath: string, extractedText = ''): number | null {
  return extractTaxYear(logicalPath) ?? (extractedText === '' ? null : extractTaxYearFromText(extractedText));
}

function folderSlug(segment: string): string {
  return segment.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
}

function isYearFolder(segment: string): boolean {
  return /^(199[0-9]|20[0-3][0-9])$/.test(segment);
}

/** True when a folder name is a generic dump such as screenshots, videos, exports, or tmp. */
export function isGenericIngestFolder(segment: string): boolean {
  return GENERIC_FOLDER_SLUG.test(folderSlug(segment));
}

function pathExtension(logicalPath: string): string {
  const base = logicalPath.replace(/\\/g, '/').split('/').pop() ?? '';
  const dot = base.lastIndexOf('.');
  return dot < 0 ? '' : base.slice(dot).toLowerCase();
}

function zipLooksGeneric(logicalPath: string): boolean {
  const segments = logicalPath.replace(/\\/g, '/').split('/').filter((s) => s.length > 0);
  return segments.some((seg) => isGenericIngestFolder(seg.replace(/\.zip$/i, '')));
}

/** True when a scanned path is a media file or an accidental generic-folder archive. */
export function shouldSkipIngestionPath(logicalPath: string): boolean {
  const ext = pathExtension(logicalPath);
  if (SKIP_INGEST_EXTS.has(ext)) return true;
  return ext === '.zip' && zipLooksGeneric(logicalPath);
}

/** Extracts a normalized client slug from the leading non-year path segment. */
export function extractClientSlug(logicalPath: string, fallbackClient = 'default-client'): string {
  const segments = logicalPath.replace(/\\/g, '/').split('/').filter((s) => s.length > 0);
  for (const seg of segments.slice(0, -1)) {
    if (isYearFolder(seg) || isGenericIngestFolder(seg)) continue;
    const slug = folderSlug(seg);
    if (slug.length > 0) return slug;
  }
  const fallback = fallbackClient.trim();
  return fallback === '' ? 'default-client' : fallback;
}

/** Infers entity type from path or filename tokens. */
export function extractEntityType(logicalPath: string): string | null {
  for (const [pattern, label] of ENTITY_PATTERNS) {
    if (pattern.test(logicalPath)) return label;
  }
  return null;
}

/** Classifies a legacy document into a deterministic accounting category. */
export function classifyDocCategory(logicalPath: string): string {
  for (const [pattern, category] of CATEGORY_PATTERNS) {
    if (pattern.test(logicalPath)) return category;
  }
  return 'other';
}

/** Validates that every numeric limit in IngestionLimits is finite and positive (FM-029). */
export function assertValidLimits(limits: IngestionLimits): void {
  const entries: readonly (readonly [string, number])[] = [
    ['maxFiles', limits.maxFiles],
    ['maxFileBytes', limits.maxFileBytes],
    ['maxZipDepth', limits.maxZipDepth],
    ['maxZipEntries', limits.maxZipEntries],
    ['maxZipEntryBytes', limits.maxZipEntryBytes],
    ['maxZipTotalBytes', limits.maxZipTotalBytes],
    ['maxCompressionRatio', limits.maxCompressionRatio],
  ];
  for (const [name, value] of entries) {
    if (!Number.isFinite(value) || value <= 0) {
      fail('INVALID_INPUT', `Ingestion limit ${name} must be a finite positive number`);
    }
  }
}

/** Sorts discovered work items newest tax years first, with undated items last. */
export function sortNewestYearsFirst<T extends { readonly taxYear: number | null; readonly relPath: string }>(
  items: readonly T[],
): T[] {
  return [...items].sort((a, b) => {
    const ya = a.taxYear ?? -1;
    const yb = b.taxYear ?? -1;
    if (ya !== yb) return yb - ya;
    return a.relPath.localeCompare(b.relPath);
  });
}
