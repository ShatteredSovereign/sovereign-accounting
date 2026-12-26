/**
 * Local-first Printer Profile store with atomic persistence (FM-006),
 * prototype-pollution guards (FM-014), Map lookups (FM-026), and finite bounded offsets (FM-029).
 */
import { join } from 'node:path';
import { fail } from '../core/errors.ts';
import { ensureSafeDir, readJsonFileOrNull, writeJsonAtomic } from '../modules/fs-atomic.ts';
import {
  MAX_OFFSET_MM,
  MAX_OFFSET_PT,
  VALID_CHECK_TEMPLATES,
  VALID_DOCUMENT_TYPES,
  VALID_OFFSET_UNITS,
  VALID_PAPER_SIZES,
  mmToPt,
  ptToMm,
  type CheckStockTemplateId,
  type OffsetUnit,
  type PaperSizeId,
  type PrintDocumentType,
  type PrinterProfile,
  type SavePrinterProfileInput,
} from './types.ts';

const PROTOTYPE_KEYS: ReadonlySet<string> = new Set(['__proto__', 'constructor', 'prototype']);
const MAX_PROFILES = 64;
const MAX_NAME_LEN = 120;
const MAX_SLUG_LEN = 48;
const ROUND_SCALE = 100;

function profilesPath(dataDir: string): string {
  return join(ensureSafeDir(dataDir), '.sovereign', 'printer-profiles.json');
}

function assertSafeString(value: string, label: string): string {
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.length > MAX_NAME_LEN || PROTOTYPE_KEYS.has(trimmed)) {
    fail('INVALID_INPUT', `Invalid ${label}`);
  }
  return trimmed;
}

function slugifyId(name: string, docType: PrintDocumentType): string {
  const slug = name
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((part) => part.length > 0)
    .join('-')
    .slice(0, MAX_SLUG_LEN);
  return `${docType}-${slug || 'profile'}`;
}

function normalizeOffset(raw: number, unit: OffsetUnit, axis: 'X' | 'Y'): { readonly mm: number; readonly pt: number } {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) {
    fail('INVALID_INPUT', `Offset ${axis} must be a finite number`);
  }
  const limit = unit === 'mm' ? MAX_OFFSET_MM : MAX_OFFSET_PT;
  if (Math.abs(raw) > limit) {
    fail('INVALID_INPUT', `Offset ${axis} (${raw} ${unit}) exceeds allowed calibration range ±${limit} ${unit}`);
  }
  if (unit === 'mm') {
    const mm = Math.round(raw * ROUND_SCALE) / ROUND_SCALE;
    return { mm, pt: mmToPt(mm) };
  }
  const pt = Math.round(raw * ROUND_SCALE) / ROUND_SCALE;
  return { mm: ptToMm(pt), pt };
}

function makeDefaultProfile(
  id: string,
  name: string,
  documentType: PrintDocumentType,
  checkStockTemplate: CheckStockTemplateId | null,
): PrinterProfile {
  return {
    id, name, documentType, checkStockTemplate,
    offsetXMm: 0, offsetYMm: 0, offsetXPt: 0, offsetYPt: 0,
    paperSize: 'letter', updatedAt: '2026-12-25T00:00:00.000Z',
  };
}

function defaultProfiles(): PrinterProfile[] {
  return [
    makeDefaultProfile('default-payroll-check', 'Default Laser Payroll Check (Top)', 'payroll-check', 'top-check'),
    makeDefaultProfile('default-irs-w2', 'Default Pre-Printed IRS W-2 (2-Up)', 'irs-w2', null),
    makeDefaultProfile('default-irs-1099', 'Default Pre-Printed IRS 1099 (2-Up)', 'irs-1099', null),
    makeDefaultProfile('default-financial-report', 'Default Financial Report (US Letter)', 'financial-report', null),
  ];
}

function isValidStoredProfile(item: unknown): item is PrinterProfile {
  if (item === null || typeof item !== 'object') return false;
  const p = item as PrinterProfile;
  return typeof p.id === 'string' && !PROTOTYPE_KEYS.has(p.id) && VALID_DOCUMENT_TYPES.has(p.documentType);
}

function readProfileMap(dataDir: string): Map<string, PrinterProfile> {
  const persisted = readJsonFileOrNull(profilesPath(dataDir));
  const source: unknown[] = Array.isArray(persisted) && persisted.length > 0 ? persisted : defaultProfiles();
  const map = new Map<string, PrinterProfile>();
  for (const item of source) {
    if (isValidStoredProfile(item)) map.set(item.id, item);
  }
  return map;
}

/** Lists all saved printer profiles (seeded with defaults on first run). */
export function listPrinterProfiles(dataDir: string): PrinterProfile[] {
  return [...readProfileMap(dataDir).values()].sort((a, b) => a.documentType.localeCompare(b.documentType) || a.name.localeCompare(b.name));
}

/** Looks up a single printer profile by id, returning null if not found. */
export function getPrinterProfile(dataDir: string, id: string): PrinterProfile | null {
  if (id.trim().length === 0 || PROTOTYPE_KEYS.has(id)) return null;
  return readProfileMap(dataDir).get(id.trim()) ?? null;
}

function resolveTemplate(docType: PrintDocumentType, raw?: CheckStockTemplateId | null): CheckStockTemplateId | null {
  if (docType !== 'payroll-check') return null;
  const candidate = raw ?? 'top-check';
  if (!VALID_CHECK_TEMPLATES.has(candidate)) {
    fail('INVALID_INPUT', `Unsupported check-stock template: ${candidate}`);
  }
  return candidate;
}

function validateProfileEnums(input: SavePrinterProfileInput): { readonly unit: OffsetUnit; readonly paperSize: PaperSizeId } {
  if (!VALID_DOCUMENT_TYPES.has(input.documentType)) {
    fail('INVALID_INPUT', `Unsupported document type: ${input.documentType}`);
  }
  const unit: OffsetUnit = input.unit ?? 'mm';
  if (!VALID_OFFSET_UNITS.has(unit)) fail('INVALID_INPUT', `Unsupported offset unit: ${unit}`);
  const paperSize: PaperSizeId = input.paperSize ?? 'letter';
  if (!VALID_PAPER_SIZES.has(paperSize)) fail('INVALID_INPUT', `Unsupported paper size: ${paperSize}`);
  return { unit, paperSize };
}

function resolveProfileId(input: SavePrinterProfileInput, name: string): string {
  if (input.id !== undefined && input.id.trim().length > 0) {
    return assertSafeString(input.id, 'printer profile id');
  }
  return slugifyId(name, input.documentType);
}

/** Validates and atomically saves (creates or updates) a printer calibration profile. */
export function savePrinterProfile(dataDir: string, input: SavePrinterProfileInput): PrinterProfile {
  const name = assertSafeString(input.name, 'printer profile name');
  const { unit, paperSize } = validateProfileEnums(input);
  const x = normalizeOffset(input.offsetX, unit, 'X');
  const y = normalizeOffset(input.offsetY, unit, 'Y');
  const id = resolveProfileId(input, name);
  const map = readProfileMap(dataDir);
  if (!map.has(id) && map.size >= MAX_PROFILES) {
    fail('NOT_ALLOWED', `Maximum printer profile limit (${MAX_PROFILES}) reached`);
  }
  const profile: PrinterProfile = {
    id,
    name,
    documentType: input.documentType,
    checkStockTemplate: resolveTemplate(input.documentType, input.checkStockTemplate),
    offsetXMm: x.mm,
    offsetYMm: y.mm,
    offsetXPt: x.pt,
    offsetYPt: y.pt,
    paperSize,
    updatedAt: new Date().toISOString(),
  };
  map.set(id, profile);
  writeJsonAtomic(profilesPath(dataDir), [...map.values()]);
  return profile;
}

/** Deletes a saved printer profile by id, returning true if removed. */
export function deletePrinterProfile(dataDir: string, id: string): boolean {
  if (id.trim().length === 0 || PROTOTYPE_KEYS.has(id)) return false;
  const map = readProfileMap(dataDir);
  const removed = map.delete(id.trim());
  if (removed) {
    writeJsonAtomic(profilesPath(dataDir), [...map.values()]);
  }
  return removed;
}
