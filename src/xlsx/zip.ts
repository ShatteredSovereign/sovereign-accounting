/**
 * Minimal, deterministic, zero-dependency ZIP writer and hardened reader built on node:zlib.
 * Enforces FM-009 (zip-slip, entry-count, uncompressed-size, compression-ratio, CRC-32)
 * and FM-029 (finite positive numeric caps).
 */
import { deflateRawSync, inflateRawSync } from 'node:zlib';
import { fail } from '../core/errors.ts';

const SIG_LOCAL = 0x04034b50;
const SIG_CENTRAL = 0x02014b50;
const SIG_EOCD = 0x06054b50;
const METHOD_STORE = 0;
const METHOD_DEFLATE = 8;
const ZIP_VERSION = 20;
const LOCAL_HEADER_LEN = 30;
const CENTRAL_HEADER_LEN = 46;
const EOCD_LEN = 22;
const MAX_EOCD_SCAN = 65557;
const CRC_POLY = 0xedb88320;
const CRC_TABLE_LEN = 256;
const BITS_PER_BYTE = 8;
const RATIO_MIN_UNCOMPRESSED = 1024;
const OFF_METHOD = 10;
const OFF_CRC = 16;
const OFF_COMP_SIZE = 20;
const OFF_LOCAL_CRC = 14;
const OFF_LOCAL_COMP_SIZE = 18;
const OFF_LOCAL_UNCOMP_SIZE = 22;
const OFF_LOCAL_NAME_LEN = 26;
const OFF_CD_UNCOMP_SIZE = 24;
const OFF_LOCAL_EXTRA_LEN = 28;
const OFF_CD_NAME_LEN = 28;
const OFF_CD_EXTRA_LEN = 30;
const OFF_CD_COMMENT_LEN = 32;
const OFF_CD_LOCAL_OFFSET = 42;
const OFF_EOCD_COUNT = 10;
const OFF_EOCD_CD_OFFSET = 16;

/** Default FM-009 archive safety limits. */
export const DEFAULT_ZIP_LIMITS: ZipReadLimits = {
  maxEntries: 256,
  maxEntryBytes: 10 * 1024 * 1024,
  maxTotalBytes: 20 * 1024 * 1024,
  maxCompressionRatio: 100,
};

/** One entry to write into a ZIP archive. */
export interface ZipEntry {
  readonly name: string;
  readonly data: Uint8Array;
}

/** Hardened FM-009 limits for reading untrusted ZIP archives. */
export interface ZipReadLimits {
  readonly maxEntries: number;
  readonly maxEntryBytes: number;
  readonly maxTotalBytes: number;
  readonly maxCompressionRatio: number;
}

interface EntryMeta {
  readonly nameBytes: Uint8Array;
  readonly rawLen: number;
  readonly compLen: number;
  readonly crc: number;
  readonly offset: number;
}

interface CentralRecord {
  readonly name: string;
  readonly method: number;
  readonly expectedCrc: number;
  readonly compSize: number;
  readonly localOffset: number;
  readonly nextPos: number;
}

function buildCrcTable(): Uint32Array {
  const tbl = new Uint32Array(CRC_TABLE_LEN);
  for (let i = 0; i < CRC_TABLE_LEN; i += 1) {
    let c = i;
    for (let k = 0; k < BITS_PER_BYTE; k += 1) {
      c = (c & 1) !== 0 ? CRC_POLY ^ (c >>> 1) : c >>> 1;
    }
    tbl[i] = c >>> 0;
  }
  return tbl;
}

const CRC_TABLE = buildCrcTable();

/** Computes IEEE 802.3 CRC-32 checksum over a byte buffer. */
export function crc32(data: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < data.length; i += 1) {
    const b = data[i] ?? 0;
    c = (CRC_TABLE[(c ^ b) & 0xff] ?? 0) ^ (c >>> BITS_PER_BYTE);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function assertSafeEntryName(name: string): void {
  const hasTraversal = name.split(/[\\/]/).includes('..');
  const isAbs = name.startsWith('/') || name.startsWith('\\') || /^[A-Za-z]:/.test(name);
  if (name.length === 0 || name.includes('\0') || isAbs || hasTraversal) {
    fail('NOT_ALLOWED', `unsafe zip entry path rejected (FM-009): "${name}"`);
  }
}

function assertLimits(limits: ZipReadLimits): void {
  const vals = [limits.maxEntries, limits.maxEntryBytes, limits.maxTotalBytes, limits.maxCompressionRatio];
  if (vals.some((v) => !Number.isFinite(v) || v <= 0)) {
    fail('INVALID_INPUT', 'all zip limits must be positive finite numbers');
  }
}

function buildLocalHeader(meta: EntryMeta): Buffer {
  const buf = Buffer.alloc(LOCAL_HEADER_LEN + meta.nameBytes.length);
  buf.writeUInt32LE(SIG_LOCAL, 0);
  buf.writeUInt16LE(ZIP_VERSION, 4);
  buf.writeUInt16LE(METHOD_DEFLATE, BITS_PER_BYTE);
  buf.writeUInt32LE(meta.crc, OFF_LOCAL_CRC);
  buf.writeUInt32LE(meta.compLen, OFF_LOCAL_COMP_SIZE);
  buf.writeUInt32LE(meta.rawLen, OFF_LOCAL_UNCOMP_SIZE);
  buf.writeUInt16LE(meta.nameBytes.length, OFF_LOCAL_NAME_LEN);
  Buffer.from(meta.nameBytes).copy(buf, LOCAL_HEADER_LEN);
  return buf;
}

function buildCentralHeader(meta: EntryMeta): Buffer {
  const buf = Buffer.alloc(CENTRAL_HEADER_LEN + meta.nameBytes.length);
  buf.writeUInt32LE(SIG_CENTRAL, 0);
  buf.writeUInt16LE(ZIP_VERSION, 4);
  buf.writeUInt16LE(ZIP_VERSION, 6);
  buf.writeUInt16LE(METHOD_DEFLATE, OFF_METHOD);
  buf.writeUInt32LE(meta.crc, OFF_CRC);
  buf.writeUInt32LE(meta.compLen, OFF_COMP_SIZE);
  buf.writeUInt32LE(meta.rawLen, OFF_CD_UNCOMP_SIZE);
  buf.writeUInt16LE(meta.nameBytes.length, OFF_CD_NAME_LEN);
  buf.writeUInt32LE(meta.offset, OFF_CD_LOCAL_OFFSET);
  Buffer.from(meta.nameBytes).copy(buf, CENTRAL_HEADER_LEN);
  return buf;
}

/** Deterministically writes a ZIP archive using raw DEFLATE compression. */
export function writeZip(entries: readonly ZipEntry[]): Uint8Array {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const entry of entries) {
    assertSafeEntryName(entry.name);
    const nameBytes = Buffer.from(entry.name, 'utf8');
    const comp = deflateRawSync(entry.data);
    const meta: EntryMeta = {
      nameBytes,
      rawLen: entry.data.byteLength,
      compLen: comp.byteLength,
      crc: crc32(entry.data),
      offset,
    };
    const local = buildLocalHeader(meta);
    locals.push(local, comp);
    centrals.push(buildCentralHeader(meta));
    offset += local.byteLength + comp.byteLength;
  }
  const cdSize = centrals.reduce((acc, b) => acc + b.byteLength, 0);
  const eocd = Buffer.alloc(EOCD_LEN);
  eocd.writeUInt32LE(SIG_EOCD, 0);
  eocd.writeUInt16LE(entries.length, BITS_PER_BYTE);
  eocd.writeUInt16LE(entries.length, OFF_EOCD_COUNT);
  eocd.writeUInt32LE(cdSize, 12);
  eocd.writeUInt32LE(offset, OFF_EOCD_CD_OFFSET);
  return new Uint8Array(Buffer.concat([...locals, ...centrals, eocd]));
}

function findEocdOffset(buf: Buffer): number {
  const minPos = Math.max(0, buf.byteLength - MAX_EOCD_SCAN);
  for (let pos = buf.byteLength - EOCD_LEN; pos >= minPos; pos -= 1) {
    if (buf.readUInt32LE(pos) === SIG_EOCD) return pos;
  }
  fail('INVALID_INPUT', 'invalid ZIP archive: missing End of Central Directory');
}

function readCentralRecord(buf: Buffer, pos: number): CentralRecord {
  if (pos + CENTRAL_HEADER_LEN > buf.byteLength || buf.readUInt32LE(pos) !== SIG_CENTRAL) {
    fail('INVALID_INPUT', 'corrupt ZIP central directory header');
  }
  const nameLen = buf.readUInt16LE(pos + OFF_CD_NAME_LEN);
  const extraLen = buf.readUInt16LE(pos + OFF_CD_EXTRA_LEN);
  const commentLen = buf.readUInt16LE(pos + OFF_CD_COMMENT_LEN);
  const name = buf.subarray(pos + CENTRAL_HEADER_LEN, pos + CENTRAL_HEADER_LEN + nameLen).toString('utf8');
  return {
    name,
    method: buf.readUInt16LE(pos + OFF_METHOD),
    expectedCrc: buf.readUInt32LE(pos + OFF_CRC),
    compSize: buf.readUInt32LE(pos + OFF_COMP_SIZE),
    localOffset: buf.readUInt32LE(pos + OFF_CD_LOCAL_OFFSET),
    nextPos: pos + CENTRAL_HEADER_LEN + nameLen + extraLen + commentLen,
  };
}

function extractEntryData(buf: Buffer, rec: CentralRecord, limits: ZipReadLimits): Uint8Array {
  const off = rec.localOffset;
  if (off + LOCAL_HEADER_LEN > buf.byteLength || buf.readUInt32LE(off) !== SIG_LOCAL) {
    fail('INVALID_INPUT', 'corrupt ZIP local file header');
  }
  const nameLen = buf.readUInt16LE(off + OFF_LOCAL_NAME_LEN);
  const extraLen = buf.readUInt16LE(off + OFF_LOCAL_EXTRA_LEN);
  const dataStart = off + LOCAL_HEADER_LEN + nameLen + extraLen;
  const dataEnd = dataStart + rec.compSize;
  if (dataEnd > buf.byteLength) fail('INVALID_INPUT', 'truncated ZIP entry payload');
  const slice = buf.subarray(dataStart, dataEnd);
  if (rec.method === METHOD_STORE) return new Uint8Array(slice);
  if (rec.method === METHOD_DEFLATE) {
    return new Uint8Array(inflateRawSync(slice, { maxOutputLength: limits.maxEntryBytes }));
  }
  fail('INVALID_INPUT', `unsupported ZIP compression method: ${String(rec.method)}`);
}

function checkBombAndCrc(rec: CentralRecord, data: Uint8Array, limits: ZipReadLimits): void {
  if (data.byteLength > limits.maxEntryBytes) {
    fail('NOT_ALLOWED', `ZIP entry "${rec.name}" exceeds maxEntryBytes`);
  }
  const checkRatio = data.byteLength >= RATIO_MIN_UNCOMPRESSED && rec.compSize > 0;
  if (checkRatio && data.byteLength / rec.compSize > limits.maxCompressionRatio) {
    fail('NOT_ALLOWED', `ZIP entry "${rec.name}" exceeds decompression bomb ratio cap (FM-009)`);
  }
  if (crc32(data) !== rec.expectedCrc) {
    fail('INVALID_INPUT', `ZIP entry "${rec.name}" failed CRC-32 verification`);
  }
}

/** Reads and verifies all entries of a ZIP archive under strict FM-009 bounds. */
export function readZip(
  bytes: Uint8Array,
  limits: ZipReadLimits = DEFAULT_ZIP_LIMITS,
): ReadonlyMap<string, Uint8Array> {
  assertLimits(limits);
  const buf = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const eocdPos = findEocdOffset(buf);
  const entryCount = buf.readUInt16LE(eocdPos + OFF_EOCD_COUNT);
  if (entryCount > limits.maxEntries) {
    fail('NOT_ALLOWED', `ZIP entry count ${String(entryCount)} exceeds cap ${String(limits.maxEntries)}`);
  }
  let pos = buf.readUInt32LE(eocdPos + OFF_EOCD_CD_OFFSET);
  let totalBytes = 0;
  const out = new Map<string, Uint8Array>();
  for (let i = 0; i < entryCount; i += 1) {
    const rec = readCentralRecord(buf, pos);
    pos = rec.nextPos;
    assertSafeEntryName(rec.name);
    if (out.has(rec.name)) fail('INVALID_INPUT', `duplicate ZIP entry: "${rec.name}"`);
    const data = extractEntryData(buf, rec, limits);
    checkBombAndCrc(rec, data, limits);
    totalBytes += data.byteLength;
    if (totalBytes > limits.maxTotalBytes) fail('NOT_ALLOWED', 'ZIP uncompressed total exceeds maxTotalBytes');
    out.set(rec.name, data);
  }
  return out;
}
