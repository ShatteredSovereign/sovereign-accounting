/**
 * Streaming SHA-256 content-addressed blob storage and safe nested ZIP extraction (FM-009).
 */
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream, existsSync, renameSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { fail } from '../core/errors.ts';
import { ensureSafeDir } from '../modules/fs-atomic.ts';
import { readZip } from '../xlsx/zip.ts';
import type { IngestionLimits } from './types.ts';

/** Result of storing a binary into the content-addressed blob store. */
export interface StoredBlobResult {
  readonly contentHash: string;
  readonly storedBlobPath: string;
  readonly deduplicated: boolean;
}

function blobPathForHash(dataDir: string, contentHash: string): string {
  const shardDir = ensureSafeDir(join(ensureSafeDir(dataDir), 'blobs', contentHash.slice(0, 2)));
  return join(shardDir, contentHash);
}

/** Computes a file's SHA-256 hex digest using a constant-memory stream. */
export async function streamFileSha256(filePath: string): Promise<string> {
  const hash = createHash('sha256');
  const stream = createReadStream(filePath);
  for await (const chunk of stream) {
    hash.update(chunk as Buffer);
  }
  return hash.digest('hex');
}

/** Stores a file into the content-addressed blob store via streaming copy (zero full-file RAM buffer). */
export async function storeFileBlobStreaming(dataDir: string, filePath: string): Promise<StoredBlobResult> {
  const contentHash = await streamFileSha256(filePath);
  const destPath = blobPathForHash(dataDir, contentHash);
  if (existsSync(destPath)) {
    return { contentHash, storedBlobPath: destPath, deduplicated: true };
  }
  const tmpPath = `${destPath}.${process.pid}.${Date.now()}.tmp`;
  try {
    await pipeline(createReadStream(filePath), createWriteStream(tmpPath, { mode: 0o600 }));
    renameSync(tmpPath, destPath);
  } catch (err) {
    if (existsSync(tmpPath)) unlinkSync(tmpPath);
    throw err;
  }
  return { contentHash, storedBlobPath: destPath, deduplicated: false };
}

/** Stores an extracted archive entry buffer into the content-addressed blob store. */
export async function storeBufferBlob(dataDir: string, data: Uint8Array): Promise<StoredBlobResult> {
  const contentHash = createHash('sha256').update(data).digest('hex');
  const destPath = blobPathForHash(dataDir, contentHash);
  if (existsSync(destPath)) {
    return { contentHash, storedBlobPath: destPath, deduplicated: true };
  }
  const tmpPath = `${destPath}.${process.pid}.${Date.now()}.tmp`;
  const writer = createWriteStream(tmpPath, { mode: 0o600 });
  try {
    await new Promise<void>((resolve, reject) => {
      writer.on('error', reject);
      writer.on('finish', resolve);
      writer.end(Buffer.from(data));
    });
    renameSync(tmpPath, destPath);
  } catch (err) {
    if (existsSync(tmpPath)) unlinkSync(tmpPath);
    throw err;
  }
  return { contentHash, storedBlobPath: destPath, deduplicated: false };
}

/** One safely extracted leaf file from a ZIP (including nested ZIPs up to maxZipDepth). */
export interface ExtractedZipLeaf {
  readonly logicalPath: string;
  readonly archivePath: string;
  readonly data: Uint8Array;
}

/**
 * Extracts leaf files from a ZIP buffer while enforcing FM-009 zip-slip, entry count,
 * uncompressed size, compression ratio, and nested-zip depth limits.
 */
export function extractZipLeavesSafely(
  zipBytes: Uint8Array,
  archiveLogicalPath: string,
  limits: IngestionLimits,
  depth = 1,
): ExtractedZipLeaf[] {
  if (depth > limits.maxZipDepth) {
    fail('NOT_ALLOWED', `Nested ZIP depth exceeds limit (${limits.maxZipDepth}): ${archiveLogicalPath}`);
  }
  const entries = readZip(zipBytes, {
    maxEntries: limits.maxZipEntries,
    maxEntryBytes: limits.maxZipEntryBytes,
    maxTotalBytes: limits.maxZipTotalBytes,
    maxCompressionRatio: limits.maxCompressionRatio,
  });
  const leaves: ExtractedZipLeaf[] = [];
  for (const [entryName, data] of entries.entries()) {
    if (entryName.endsWith('/')) continue;
    const combined = `${archiveLogicalPath}!/${entryName}`;
    if (entryName.toLowerCase().endsWith('.zip')) {
      const nested = extractZipLeavesSafely(data, combined, limits, depth + 1);
      leaves.push(...nested);
    } else {
      leaves.push({ logicalPath: combined, archivePath: archiveLogicalPath, data });
    }
  }
  return leaves;
}
