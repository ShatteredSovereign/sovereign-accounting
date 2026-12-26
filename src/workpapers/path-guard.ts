/**
 * Strict path-traversal, symlink, Windows-reserved-name, and size guards for workpapers
 * (FM-008, FM-010, FM-014, FM-029, FM-031).
 */
import { existsSync, lstatSync, mkdirSync, realpathSync } from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';
import { hasControlChars } from '../backup/fs-safe.ts';
import { fail } from '../core/errors.ts';
import { DEFAULT_MAX_WORKPAPER_BYTES } from './types.ts';

const CLIENT_UUID_RE = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/;
const WINDOWS_RESERVED = new Set<string>([
  'CON', 'PRN', 'AUX', 'NUL',
  'COM1', 'COM2', 'COM3', 'COM4', 'COM5', 'COM6', 'COM7', 'COM8', 'COM9',
  'LPT1', 'LPT2', 'LPT3', 'LPT4', 'LPT5', 'LPT6', 'LPT7', 'LPT8', 'LPT9',
]);
const FORBIDDEN_KEYS = new Set<string>(['__proto__', 'constructor', 'prototype']);

function isReservedSegment(seg: string): boolean {
  const base = seg.split('.')[0]?.toUpperCase() ?? '';
  return WINDOWS_RESERVED.has(base) || FORBIDDEN_KEYS.has(seg);
}

/** Validates a client UUID folder name against path traversal and reserved names. */
export function validateClientUuid(clientUuid: string): string {
  const trimmed = clientUuid.trim();
  if (!CLIENT_UUID_RE.test(trimmed) || isReservedSegment(trimmed)) {
    fail('INVALID_INPUT', `invalid clientUuid: "${clientUuid}"`);
  }
  return trimmed;
}

function assertSafeSegment(part: string, fullPath: string): void {
  if (part.length === 0 || part === '.' || part === '..' || isReservedSegment(part)) {
    fail('NOT_ALLOWED', `unsafe workpaper path segment in "${fullPath}"`);
  }
}

/** Validates and normalizes a relative POSIX path inside a client's workpapers/ folder. */
export function validateWorkpaperRelPath(relativePath: string): string {
  if (relativePath.length === 0 || hasControlChars(relativePath)) {
    fail('INVALID_INPUT', 'workpaper relativePath must be non-empty without control characters');
  }
  const normalized = relativePath.replace(/\\/g, '/');
  if (normalized.startsWith('/') || /^[a-zA-Z]:/.test(normalized)) {
    fail('NOT_ALLOWED', `absolute workpaper path rejected: "${relativePath}"`);
  }
  const parts = normalized.split('/');
  for (const part of parts) assertSafeSegment(part, relativePath);
  return parts.join('/');
}

/** Ensures every existing ancestor from baseDir down to targetPath is free of symlinks. */
export function assertNoSymlinkAncestors(baseDir: string, targetPath: string): void {
  const realBase = realpathSync(baseDir);
  const prefix = realBase.endsWith(sep) ? realBase : `${realBase}${sep}`;
  const resolved = resolve(targetPath);
  if (resolved !== realBase && !resolved.startsWith(prefix)) {
    fail('NOT_ALLOWED', `workpaper path escapes client directory: "${targetPath}"`);
  }
  let cursor = resolved;
  while (cursor.length > realBase.length) {
    if (existsSync(cursor)) {
      if (lstatSync(cursor).isSymbolicLink()) {
        fail('NOT_ALLOWED', `symlink rejected inside workpaper tree: "${cursor}"`);
      }
      const realCursor = realpathSync(cursor);
      if (realCursor !== realBase && !realCursor.startsWith(prefix)) {
        fail('NOT_ALLOWED', `resolved workpaper path escapes root: "${cursor}"`);
      }
    }
    const parent = dirname(cursor);
    if (parent === cursor) break;
    cursor = parent;
  }
}

/** Resolves a validated relative path safely under baseDir, rejecting symlinks and escapes. */
export function resolveSafeWorkpaperPath(baseDir: string, relPath: string): string {
  mkdirSync(baseDir, { recursive: true });
  const realBase = realpathSync(baseDir);
  const cleanRel = validateWorkpaperRelPath(relPath);
  const target = resolve(join(realBase, ...cleanRel.split('/')));
  assertNoSymlinkAncestors(realBase, target);
  return target;
}

/** Validates incoming byte payload size against a finite positive ceiling (FM-029). */
export function assertValidWorkpaperSize(bytes: number, maxBytes?: number): void {
  const limit = maxBytes ?? DEFAULT_MAX_WORKPAPER_BYTES;
  if (!Number.isFinite(limit) || limit <= 0) {
    fail('INVALID_INPUT', 'maxBytes must be a finite positive number');
  }
  if (!Number.isFinite(bytes) || bytes > limit) {
    fail('INVALID_INPUT', `workpaper size ${bytes} exceeds maximum allowed ${limit} bytes`);
  }
}
