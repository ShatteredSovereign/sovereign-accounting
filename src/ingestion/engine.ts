/**
 * 20-Year Streaming Whole-Folder Legacy Ingestion Engine.
 * Walks an entire legacy client folder tree with symlink rejection, newest-years-first priority,
 * safe nested ZIP extraction, streaming SHA-256 deduplicated blobs, and resumable atomic checkpoints.
 */
import { createHash } from 'node:crypto';
import { appendFileSync, closeSync, existsSync, lstatSync, openSync, readdirSync, readFileSync, readSync, realpathSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { fail } from '../core/errors.ts';
import { assertInsideRoot, ensureSafeDir, readJsonFileOrNull, writeJsonAtomic } from '../modules/fs-atomic.ts';
import { extractZipLeavesSafely, storeBufferBlob, storeFileBlobStreaming } from './blobs.ts';
import { assertValidLimits, classifyDocCategory, extractClientSlug, extractEntityType, extractTaxYear, resolveDocumentTaxYear, shouldSkipIngestionPath, sortNewestYearsFirst } from './classify.ts';
import { DEFAULT_INGESTION_LIMITS, type IngestedDocRecord, type IngestionCheckpoint, type IngestionError, type IngestionLimits, type IngestionSummary } from './types.ts';

interface DiscoveredFile {
  readonly absPath: string;
  readonly relPath: string;
  readonly sizeBytes: number;
  readonly mtimeMs: number;
  readonly taxYear: number | null;
}

interface WalkState {
  readonly rootReal: string;
  readonly maxFiles: number;
  readonly files: DiscoveredFile[];
  readonly errors: IngestionError[];
  skippedMedia: number;
  truncated: boolean;
}

const TEXT_PEEK_BYTES = 8_192;

function peekFileText(absPath: string, sizeBytes: number): string {
  const length = Math.min(sizeBytes, TEXT_PEEK_BYTES);
  if (length <= 0) return '';
  const fd = openSync(absPath, 'r');
  try {
    const buf = Buffer.alloc(length);
    const read = readSync(fd, buf, 0, length, 0);
    return buf.subarray(0, read).toString('utf8');
  } finally {
    closeSync(fd);
  }
}

function recordDiscoveredFile(candidate: string, state: WalkState, sizeBytes: number, mtimeMs: number): void {
  const relPath = relative(state.rootReal, candidate).replace(/\\/g, '/');
  if (shouldSkipIngestionPath(relPath)) {
    state.skippedMedia += 1;
    return;
  }
  state.files.push({
    absPath: candidate,
    relPath,
    sizeBytes,
    mtimeMs: Math.trunc(mtimeMs),
    taxYear: extractTaxYear(relPath),
  });
}

function visitWalkEntry(dirAbs: string, name: string, state: WalkState): void {
  const candidate = assertInsideRoot(state.rootReal, join(dirAbs, name));
  const st = lstatSync(candidate);
  if (st.isSymbolicLink()) {
    state.errors.push({ path: relative(state.rootReal, candidate), code: 'SYMLINK_SKIPPED', message: 'Symlink rejected (FM-031)' });
    return;
  }
  if (st.isDirectory()) {
    walkDirectory(candidate, state);
    return;
  }
  if (st.isFile()) recordDiscoveredFile(candidate, state, st.size, st.mtimeMs);
}

function walkDirectory(dirAbs: string, state: WalkState): void {
  const entries = readdirSync(dirAbs);
  for (const name of entries) {
    if (state.files.length >= state.maxFiles) {
      state.truncated = true;
      return;
    }
    visitWalkEntry(dirAbs, name, state);
  }
}

function computeRunId(sourceReal: string): string {
  return `ing-${createHash('sha256').update(sourceReal, 'utf8').digest('hex').slice(0, 12)}`;
}

function checkpointPath(dataDir: string, runId: string): string {
  const dir = ensureSafeDir(join(ensureSafeDir(dataDir), 'ingestion', 'checkpoints'));
  return join(dir, `${runId}.json`);
}

function indexPath(dataDir: string): string {
  const dir = ensureSafeDir(join(ensureSafeDir(dataDir), 'ingestion'));
  return join(dir, 'index.jsonl');
}

function fileCheckpointKey(file: DiscoveredFile): string {
  return `${file.relPath}|${file.sizeBytes}|${file.mtimeMs}`;
}

function appendIndexRecord(dataDir: string, record: IngestedDocRecord): void {
  appendFileSync(indexPath(dataDir), `${JSON.stringify(record)}\n`, { encoding: 'utf8', mode: 0o600 });
}

function buildDocRecord(input: {
  readonly logicalPath: string;
  readonly sizeBytes: number;
  readonly fromArchive: string | null;
  readonly blob: { readonly contentHash: string; readonly storedBlobPath: string };
  readonly defaultClient: string;
  readonly extractedText?: string;
}): IngestedDocRecord {
  return {
    contentHash: input.blob.contentHash,
    logicalPath: input.logicalPath,
    clientSlug: extractClientSlug(input.logicalPath, input.defaultClient),
    taxYear: resolveDocumentTaxYear(input.logicalPath, input.extractedText ?? ''),
    entityType: extractEntityType(input.logicalPath),
    docCategory: classifyDocCategory(input.logicalPath),
    sizeBytes: input.sizeBytes,
    fromArchive: input.fromArchive,
    storedBlobPath: input.blob.storedBlobPath,
    ingestedAt: new Date().toISOString(),
  };
}

interface ProcessCounters {
  newlyIngested: number;
  skippedCheckpoint: number;
  deduplicatedBlobs: number;
  archivesExtracted: number;
  skippedMedia: number;
  readonly years: Set<number>;
  readonly clients: Set<string>;
  readonly errors: IngestionError[];
}

async function processZipFile(
  ctx: { readonly dataDir: string; readonly limits: IngestionLimits; readonly defaultClient: string },
  file: DiscoveredFile,
  counters: ProcessCounters,
): Promise<string> {
  const raw = readFileSync(file.absPath);
  const leaves = extractZipLeavesSafely(raw, file.relPath, ctx.limits);
  counters.archivesExtracted += 1;
  let lastHash = createHash('sha256').update(raw).digest('hex');
  for (const leaf of leaves) {
    if (shouldSkipIngestionPath(leaf.logicalPath)) {
      counters.skippedMedia += 1;
      continue;
    }
    const blob = await storeBufferBlob(ctx.dataDir, leaf.data);
    lastHash = blob.contentHash;
    if (blob.deduplicated) counters.deduplicatedBlobs += 1;
    const rec = buildDocRecord({
      logicalPath: leaf.logicalPath,
      sizeBytes: leaf.data.byteLength,
      fromArchive: leaf.archivePath,
      blob,
      defaultClient: ctx.defaultClient,
      extractedText: Buffer.from(leaf.data.subarray(0, TEXT_PEEK_BYTES)).toString('utf8'),
    });
    appendIndexRecord(ctx.dataDir, rec);
    counters.newlyIngested += 1;
    if (rec.taxYear !== null) counters.years.add(rec.taxYear);
    counters.clients.add(rec.clientSlug);
  }
  return lastHash;
}

async function processRegularFile(
  ctx: { readonly dataDir: string; readonly defaultClient: string },
  file: DiscoveredFile,
  counters: ProcessCounters,
): Promise<string> {
  const blob = await storeFileBlobStreaming(ctx.dataDir, file.absPath);
  if (blob.deduplicated) counters.deduplicatedBlobs += 1;
  const rec = buildDocRecord({
    logicalPath: file.relPath,
    sizeBytes: file.sizeBytes,
    fromArchive: null,
    blob,
    defaultClient: ctx.defaultClient,
    extractedText: peekFileText(file.absPath, file.sizeBytes),
  });
  appendIndexRecord(ctx.dataDir, rec);
  counters.newlyIngested += 1;
  if (rec.taxYear !== null) counters.years.add(rec.taxYear);
  counters.clients.add(rec.clientSlug);
  return blob.contentHash;
}

function lastSummaryPath(dataDir: string): string {
  const dir = ensureSafeDir(join(ensureSafeDir(dataDir), 'ingestion'));
  return join(dir, 'last-summary.json');
}

/** Reads the most recent whole-folder ingestion summary, if one was saved. */
export function readLastIngestionSummary(dataDir: string): IngestionSummary | null {
  return readJsonFileOrNull(lastSummaryPath(dataDir)) as IngestionSummary | null;
}

/** Reads all indexed legacy documents from <dataDir>/ingestion/index.jsonl. */
export function readIngestedIndex(dataDir: string): readonly IngestedDocRecord[] {
  const p = indexPath(dataDir);
  if (!existsSync(p)) return [];
  return readFileSync(p, 'utf8')
    .split('\n')
    .filter((l) => l.trim().length > 0)
    .map((l) => JSON.parse(l) as IngestedDocRecord);
}

/** Options for running the whole-folder legacy ingestion engine. */
export interface RunIngestionOptions {
  readonly dataDir: string;
  readonly sourceDir: string;
  readonly limits?: Partial<IngestionLimits>;
  readonly defaultClient?: string;
}

function validateSourceRoot(sourceDir: string): string {
  const absSource = resolve(sourceDir);
  if (!existsSync(absSource)) fail('NOT_FOUND', `Source folder does not exist: ${absSource}`);
  const st = lstatSync(absSource);
  if (st.isSymbolicLink() || !st.isDirectory()) {
    fail('NOT_ALLOWED', `Source folder must be a real directory, not a symlink: ${absSource}`);
  }
  return realpathSync(absSource);
}

async function ingestOneDiscoveredFile(
  ctx: { readonly dataDir: string; readonly runId: string; readonly rootReal: string; readonly cpFile: string; readonly limits: IngestionLimits; readonly defaultClient: string },
  file: DiscoveredFile,
  completed: Record<string, string>,
  counters: ProcessCounters,
): Promise<void> {
  const key = fileCheckpointKey(file);
  if (Object.hasOwn(completed, key)) { counters.skippedCheckpoint += 1; return; }
  if (file.sizeBytes > ctx.limits.maxFileBytes) {
    counters.errors.push({ path: file.relPath, code: 'FILE_TOO_LARGE', message: `Exceeds maxFileBytes (${ctx.limits.maxFileBytes})` });
    return;
  }
  try {
    const hash = file.relPath.toLowerCase().endsWith('.zip')
      ? await processZipFile(ctx, file, counters)
      : await processRegularFile(ctx, file, counters);
    completed[key] = hash;
    writeJsonAtomic(ctx.cpFile, {
      schemaVersion: '1.0.0',
      runId: ctx.runId,
      sourceRoot: ctx.rootReal,
      completedKeys: completed,
      updatedAt: new Date().toISOString(),
    } satisfies IngestionCheckpoint);
  } catch (err) {
    counters.errors.push({ path: file.relPath, code: 'INGEST_ERROR', message: (err as Error).message });
  }
}

/**
 * Runs a resumable, idempotent, newest-years-first whole-folder legacy ingestion.
 * Streams regular files for flat RAM usage, deduplicates binaries by SHA-256, and safely unpacks ZIPs.
 */
export async function runWholeFolderIngestion(options: RunIngestionOptions): Promise<IngestionSummary> {
  const limits: IngestionLimits = { ...DEFAULT_INGESTION_LIMITS, ...options.limits };
  assertValidLimits(limits);
  const rootReal = validateSourceRoot(options.sourceDir);
  const runId = computeRunId(rootReal);
  const walkState: WalkState = { rootReal, maxFiles: limits.maxFiles, files: [], errors: [], skippedMedia: 0, truncated: false };
  walkDirectory(rootReal, walkState);
  const ordered = sortNewestYearsFirst(walkState.files);
  const cpFile = checkpointPath(options.dataDir, runId);
  const prior = readJsonFileOrNull(cpFile) as IngestionCheckpoint | null;
  const completed: Record<string, string> = prior ? { ...prior.completedKeys } : {};
  const counters: ProcessCounters = {
    newlyIngested: 0,
    skippedCheckpoint: 0,
    deduplicatedBlobs: 0,
    archivesExtracted: 0,
    skippedMedia: walkState.skippedMedia,
    years: new Set<number>(),
    clients: new Set<string>(),
    errors: [...walkState.errors],
  };
  const defaultClient = (options.defaultClient ?? '').trim() || 'default-client';
  const ctx = { dataDir: options.dataDir, runId, rootReal, cpFile, limits, defaultClient };
  for (const file of ordered) {
    await ingestOneDiscoveredFile(ctx, file, completed, counters);
  }
  const summary = summarizeIngestionRun({ runId, rootReal, orderedCount: ordered.length, counters, truncated: walkState.truncated });
  writeJsonAtomic(lastSummaryPath(options.dataDir), summary);
  return summary;
}

function summarizeIngestionRun(input: {
  readonly runId: string;
  readonly rootReal: string;
  readonly orderedCount: number;
  readonly counters: ProcessCounters;
  readonly truncated: boolean;
}): IngestionSummary {
  return {
    runId: input.runId,
    sourceRoot: input.rootReal,
    totalDiscovered: input.orderedCount,
    newlyIngested: input.counters.newlyIngested,
    skippedCheckpoint: input.counters.skippedCheckpoint,
    skippedMedia: input.counters.skippedMedia,
    deduplicatedBlobs: input.counters.deduplicatedBlobs,
    archivesExtracted: input.counters.archivesExtracted,
    errors: input.counters.errors,
    yearsFound: [...input.counters.years].sort((a, b) => b - a),
    clientsFound: [...input.counters.clients].sort(),
    truncated: input.truncated,
  };
}
