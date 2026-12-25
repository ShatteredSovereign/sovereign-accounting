/**
 * Optional zero-hard-dependency adapter hook for sovereign-pdf-extract (FM-019, FM-027, FM-029).
 * Validates PDF magic bytes (rejecting offset-0 rival formats), enforces finite byte/page caps,
 * delegates extraction to an injected or dynamically loaded hook, and runs every extracted page
 * through the deterministic zero-LLM untrusted-text sanitizer.
 */
import { fail } from '../core/errors.ts';
import { scanUntrustedText, type SanitizeFinding } from '../security/sanitizer.ts';

/** Default maximum PDF payload accepted by extractPdfForIntake (25 MiB). */
export const DEFAULT_MAX_PDF_BYTES = 25 * 1024 * 1024;
/** Default maximum pages extracted per PDF document. */
export const DEFAULT_MAX_PDF_PAGES = 200;
const PDF_HEADER_WINDOW = 1024;

/** One extracted page of text from a PDF document. */
export interface PdfExtractedPage {
  readonly page: number;
  readonly text: string;
}

/** Injectable or dynamically loaded PDF text extraction hook. */
export interface PdfExtractorHook {
  readonly id: string;
  extract(
    pdfBytes: Uint8Array,
    options?: { readonly maxPages?: number },
  ): Promise<readonly PdfExtractedPage[]>;
}

/** Options controlling extractPdfForIntake bounds and extractor hook. */
export interface PdfIntakeOptions {
  readonly extractor?: PdfExtractorHook;
  readonly maxBytes?: number;
  readonly maxPages?: number;
  readonly moduleSpecifier?: string;
}

/** Sanitized PDF extraction result ready for accounting intake. */
export interface PdfExtractionResult {
  readonly extractorId: string;
  readonly pages: readonly PdfExtractedPage[];
  readonly sanitizedPages: readonly PdfExtractedPage[];
  readonly sanitizedText: string;
  readonly flagged: boolean;
  readonly findings: readonly SanitizeFinding[];
}

const RIVAL_SIGNATURES: readonly { readonly name: string; readonly bytes: readonly number[] }[] = [
  { name: 'PNG', bytes: [0x89, 0x50, 0x4e, 0x47] },
  { name: 'JPEG', bytes: [0xff, 0xd8, 0xff] },
  { name: 'ZIP', bytes: [0x50, 0x4b, 0x03, 0x04] },
  { name: 'TIFF-LE', bytes: [0x49, 0x49, 0x2a, 0x00] },
  { name: 'TIFF-BE', bytes: [0x4d, 0x4d, 0x00, 0x2a] },
];

function matchesPrefix(buf: Uint8Array, prefix: readonly number[]): boolean {
  if (buf.length < prefix.length) return false;
  for (let i = 0; i < prefix.length; i += 1) {
    if (buf[i] !== prefix[i]) return false;
  }
  return true;
}

/** Validates PDF magic bytes while rejecting offset-0 rival formats (FM-027). */
export function assertPdfMagicBytes(pdfBytes: Uint8Array): void {
  for (const sig of RIVAL_SIGNATURES) {
    if (matchesPrefix(pdfBytes, sig.bytes)) {
      fail('INVALID_INPUT', `rejected polyglot input: starts with ${sig.name} magic bytes`);
    }
  }
  const head = new TextDecoder('latin1').decode(pdfBytes.subarray(0, PDF_HEADER_WINDOW));
  if (!head.includes('%PDF-')) {
    fail('INVALID_INPUT', 'input does not contain a %PDF- header within the first 1024 bytes');
  }
}

function assertPositiveFiniteInt(value: number, name: string): number {
  if (!Number.isFinite(value) || !Number.isInteger(value) || value <= 0) {
    fail('INVALID_INPUT', `${name} must be a positive finite integer`);
  }
  return value;
}

type DynamicPdfModule = Readonly<Record<string, unknown>>;

function normalizePageEntry(item: unknown, idx: number): PdfExtractedPage {
  if (typeof item === 'string') return { page: idx + 1, text: item };
  const rec = item as Readonly<Record<string, unknown>>;
  const page = typeof rec['page'] === 'number' ? rec['page'] : idx + 1;
  const text = typeof rec['text'] === 'string' ? rec['text'] : '';
  return { page, text };
}

function normalizeObjectResult(obj: Readonly<Record<string, unknown>>): readonly PdfExtractedPage[] | null {
  if (Array.isArray(obj['pages'])) return obj['pages'].map(normalizePageEntry);
  if (typeof obj['text'] === 'string') return [{ page: 1, text: obj['text'] }];
  return null;
}

function normalizeDynamicPages(raw: unknown): readonly PdfExtractedPage[] {
  if (typeof raw === 'string') return [{ page: 1, text: raw }];
  if (Array.isArray(raw)) return raw.map(normalizePageEntry);
  if (raw !== null && typeof raw === 'object') {
    const out = normalizeObjectResult(raw as Readonly<Record<string, unknown>>);
    if (out !== null) return out;
  }
  fail('INVALID_INPUT', 'PDF extractor returned an unrecognized result shape');
}

function pickExtractFn(mod: DynamicPdfModule): ((bytes: Uint8Array, opts?: unknown) => unknown) | null {
  for (const key of ['extractPdfText', 'extractText', 'extract']) {
    if (Object.hasOwn(mod, key) && typeof mod[key] === 'function') {
      return mod[key] as (bytes: Uint8Array, opts?: unknown) => unknown;
    }
  }
  return null;
}

/**
 * Dynamically loads the optional sibling package `sovereign-pdf-extract` (zero hard dependency).
 * Fails closed with an actionable error when the package is not installed.
 */
export async function loadOptionalPdfExtractor(
  specifier = 'sovereign-pdf-extract',
): Promise<PdfExtractorHook> {
  let mod: DynamicPdfModule;
  try {
    mod = (await import(specifier)) as DynamicPdfModule;
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    fail(
      'INVALID_INPUT',
      `optional PDF extractor "${specifier}" is not installed (${detail}); install sovereign-pdf-extract or pass an explicit extractor hook`,
    );
  }
  const fn = pickExtractFn(mod);
  if (fn === null) {
    fail('INVALID_INPUT', `module "${specifier}" does not export extractPdfText, extractText, or extract`);
  }
  return {
    id: specifier,
    async extract(pdfBytes, opts) {
      const raw = await Promise.resolve(fn(pdfBytes, opts));
      return normalizeDynamicPages(raw);
    },
  };
}

/**
 * Extracts text from a PDF buffer using an injected or optional sovereign-pdf-extract hook
 * and sanitizes every page through the deterministic zero-LLM sanitizer (FM-019).
 */
export async function extractPdfForIntake(
  pdfBytes: Uint8Array,
  options: PdfIntakeOptions = {},
): Promise<PdfExtractionResult> {
  const maxBytes = assertPositiveFiniteInt(options.maxBytes ?? DEFAULT_MAX_PDF_BYTES, 'maxBytes');
  const maxPages = assertPositiveFiniteInt(options.maxPages ?? DEFAULT_MAX_PDF_PAGES, 'maxPages');
  if (pdfBytes.byteLength === 0 || pdfBytes.byteLength > maxBytes) {
    fail('INVALID_INPUT', `PDF byte length ${pdfBytes.byteLength} exceeds bounds (1..${maxBytes})`);
  }
  assertPdfMagicBytes(pdfBytes);
  const hook = options.extractor ?? (await loadOptionalPdfExtractor(options.moduleSpecifier));
  const rawPages = await hook.extract(pdfBytes, { maxPages });
  if (rawPages.length > maxPages) {
    fail('INVALID_INPUT', `PDF extractor returned ${rawPages.length} pages, exceeding maxPages=${maxPages}`);
  }
  const sanitizedPages: PdfExtractedPage[] = [];
  const findings: SanitizeFinding[] = [];
  for (const p of rawPages) {
    const scan = scanUntrustedText(p.text);
    sanitizedPages.push({ page: p.page, text: scan.cleanText });
    findings.push(...scan.findings);
  }
  return {
    extractorId: hook.id,
    pages: rawPages,
    sanitizedPages,
    sanitizedText: sanitizedPages.map((p) => p.text).join('\n'),
    flagged: findings.length > 0,
    findings,
  };
}
