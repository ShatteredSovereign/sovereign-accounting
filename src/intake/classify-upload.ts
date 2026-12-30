/**
 * Classify an uploaded client file by bytes and CSV headers so batch intake can
 * route it without trusting the filename. Unknown files are still stored.
 */
import { decodeText, normalizeCsvHeader, readCsv } from '../core/csv.ts';
import { looksLikeOnchainHeaders } from './onchain-ledger.ts';

/** What batch intake will try to do with one uploaded file. */
export type UploadKind =
  | 'bank-csv'
  | 'payout-csv'
  | 'vendor-roster'
  | 'trial-balance'
  | 'realization-csv'
  | 'ofx'
  | 'xlsx'
  | 'card-pdf'
  | 'pdf'
  | 'image'
  | 'text'
  | 'unparsed';

const PDF_MAGIC = Buffer.from('%PDF-');
const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47]);
const JPEG_MAGIC = Buffer.from([0xff, 0xd8, 0xff]);
const GIF_MAGIC = Buffer.from('GIF8');
const ZIP_MAGIC = Buffer.from([0x50, 0x4b, 0x03, 0x04]);
const PDF_HEADER_SCAN = 1024;

function startsWith(bytes: Buffer, magic: Buffer): boolean {
  return bytes.length >= magic.length && bytes.subarray(0, magic.length).equals(magic);
}

function csvHeaders(bytes: Buffer): readonly string[] {
  try {
    const text = decodeText(bytes).text;
    const headerLine = text.split(/\r?\n/u).find((line) => line.trim() !== '') ?? '';
    if (headerLine === '') return [];
    const records = readCsv(`${headerLine}\n`, { limits: { maxRecords: 2, maxFields: 80, maxFieldChars: 2000 } });
    const header = records[0];
    return header === undefined ? [] : header.fields.map(normalizeCsvHeader);
  } catch {
    // intentional-fallback: unreadable CSV headers mean the file is stored and shown, not parsed
    return [];
  }
}

function hasAny(names: readonly string[], options: readonly string[]): boolean {
  return options.some((o) => names.includes(o));
}

function looksLikePayout(names: readonly string[]): boolean {
  const id = hasAny(names, ['payout id', 'payoutid', 'id']);
  const gross = names.some((n) => n.includes('gross'));
  const net = names.some((n) => n.startsWith('net ') || n.includes('net bank') || n.includes('net deposit') || n.includes('net payout'));
  const fee = names.some((n) => n.includes('fee'));
  return id && (gross || net) && (fee || names.some((n) => n.includes('refund')));
}

function rosterHasTax(names: readonly string[]): boolean {
  return names.some((n) => n.includes('w9') || n.includes('w 9') || n.includes('tax classification') || n.includes('tax form') || n.includes('entity type'));
}

function looksLikeVendorRoster(names: readonly string[]): boolean {
  const named = hasAny(names, ['vendor id', 'payee id', 'vendor', 'legal name', 'vendor name', 'payee name', 'name']);
  const money = names.some((n) => n === 'amount' || n.includes('gross') || n === 'debit' || n === 'credit');
  return named && rosterHasTax(names) && !money;
}

function looksLikeTrialBalance(names: readonly string[]): boolean {
  const account = hasAny(names, ['account', 'account code', 'account number', 'acct']);
  const debit = names.some((n) => n.includes('debit'));
  const credit = names.some((n) => n.includes('credit'));
  return account && debit && credit;
}

function looksLikeRealization(names: readonly string[]): boolean {
  return names.includes('sale txn id') && names.includes('date sold');
}

function looksLikeBankCsv(names: readonly string[]): boolean {
  const date = names.some((n) => n.includes('date') || n === 'timestamp');
  const amount = names.some((n) => n === 'amount' || n.includes('amount') || n.includes('cash change') || n === 'debit' || n === 'credit');
  return date && amount;
}

function classifyCsv(bytes: Buffer): UploadKind {
  const names = csvHeaders(bytes);
  if (looksLikeRealization(names)) return 'realization-csv';
  if (looksLikePayout(names)) return 'payout-csv';
  if (looksLikeVendorRoster(names)) return 'vendor-roster';
  if (looksLikeTrialBalance(names)) return 'trial-balance';
  if (looksLikeOnchainHeaders(names) || looksLikeBankCsv(names)) return 'bank-csv';
  return 'unparsed';
}

function hasWord(window: string, word: string): boolean {
  return new RegExp(`(?:^|[^a-z])${word}(?:[^a-z]|$)`, 'u').test(window);
}

function classifyPdf(bytes: Buffer): UploadKind {
  const window = bytes.subarray(0, Math.min(bytes.length, 4096)).toString('latin1').toLowerCase();
  const card = hasWord(window, 'visa') || hasWord(window, 'ink') || hasWord(window, 'mastercard') || window.includes('credit card');
  const cycle = window.includes('statements') || window.includes('billing cycle') || window.includes('statement cycle');
  if (cycle && card) return 'card-pdf';
  return 'pdf';
}

function looksLikeWebp(bytes: Buffer): boolean {
  return bytes.length >= 12 && bytes.subarray(0, 4).toString('ascii') === 'RIFF' && bytes.subarray(8, 12).toString('ascii') === 'WEBP';
}

function looksLikePdf(bytes: Buffer): boolean {
  return startsWith(bytes, PDF_MAGIC) || bytes.subarray(0, Math.min(bytes.length, PDF_HEADER_SCAN)).includes(PDF_MAGIC);
}

function classifyBinary(bytes: Buffer): UploadKind | null {
  if (startsWith(bytes, PNG_MAGIC) || startsWith(bytes, JPEG_MAGIC) || startsWith(bytes, GIF_MAGIC) || looksLikeWebp(bytes)) return 'image';
  if (looksLikePdf(bytes)) return classifyPdf(bytes);
  if (startsWith(bytes, ZIP_MAGIC)) return 'xlsx';
  return null;
}

function classifyNamedText(lower: string, bytes: Buffer): UploadKind {
  if (lower.endsWith('.xlsx')) return 'xlsx';
  if (['.ofx', '.qfx', '.qbo'].some((ext) => lower.endsWith(ext))) return 'ofx';
  if (lower.endsWith('.md') || lower.endsWith('.txt')) return 'text';
  if (lower.endsWith('.csv') || looksLikeTextCsv(bytes)) return classifyCsv(bytes);
  return looksLikePlainText(bytes) ? 'text' : 'unparsed';
}

/** Classify upload bytes. Filename is used only after magic-byte checks (FM-027). */
export function classifyUpload(filename: string, bytes: Buffer): UploadKind {
  const binary = classifyBinary(bytes);
  if (binary !== null) return binary;
  return classifyNamedText(filename.toLowerCase(), bytes);
}

function looksLikeTextCsv(bytes: Buffer): boolean {
  if (bytes.includes(0)) return false;
  const sample = bytes.subarray(0, Math.min(bytes.length, 400)).toString('utf8');
  return sample.includes(',') && sample.includes('\n');
}

function looksLikePlainText(bytes: Buffer): boolean {
  if (bytes.includes(0) || bytes.length === 0) return false;
  const sample = bytes.subarray(0, Math.min(bytes.length, 200)).toString('utf8');
  return /^[\t\n\r\x20-\x7e\u00a0-\uffff]+$/u.test(sample);
}
