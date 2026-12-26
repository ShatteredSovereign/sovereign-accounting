/**
 * Strict least-privilege airgap boundary for document intake and staging (FM-006, FM-008, FM-011, FM-019, FM-031).
 * Enforces read-only intake dir, write-only staging dir, no shell/arbitrary fs/web tools,
 * and network locked to 127.0.0.1 or a single pinned HTTPS BYOK endpoint.
 */
import { randomBytes } from 'node:crypto';
import {
  closeSync,
  constants,
  fstatSync,
  fsyncSync,
  lstatSync,
  openSync,
  readSync,
  realpathSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, join, resolve, sep } from 'node:path';
import { fail } from '../core/errors.ts';
import { validateEndpointUrl, type NetworkAirgapPolicy } from './endpoint.ts';

/** Default maximum bytes read from a single airgapped intake file (20 MiB). */
export const DEFAULT_MAX_AIRGAP_READ_BYTES = 20 * 1024 * 1024;
const READ_CHUNK_BYTES = 64 * 1024;

/** Tool names explicitly permitted inside an airgapped accounting subagent session. */
export const ALLOWED_AIRGAP_TOOLS: ReadonlySet<string> = new Set([
  'books_status',
  'list_accounts',
  'list_sources',
  'list_proposals',
  'show_proposal',
  'review_queue',
  'trial_balance',
  'general_ledger',
  'verify_books',
  'intake_file',
  'propose_entry',
  'search_workpapers',
  'get_neighbors',
]);

/** Configuration for a least-privilege airgap boundary. */
export interface AirgapPolicy {
  readonly intakeDir: string;
  readonly stagingDir: string;
  readonly network: NetworkAirgapPolicy;
  readonly allowedTools?: readonly string[];
  readonly maxReadBytes?: number;
}

/** Runtime boundary enforcing filesystem, tool, and network airgap invariants. */
export interface AirgapBoundary {
  readonly intakeRoot: string;
  readonly stagingRoot: string;
  readonly maxReadBytes: number;
  assertToolAllowed(toolName: string): void;
  assertEndpointAllowed(url: string): URL;
  readIntakeBytes(relativePath: string): Uint8Array;
  writeStagingAtomic(relativePath: string, data: string | Uint8Array): string;
}

function assertFinitePositiveBytes(raw: number | undefined): number {
  const limit = raw ?? DEFAULT_MAX_AIRGAP_READ_BYTES;
  if (!Number.isFinite(limit) || !Number.isInteger(limit) || limit <= 0) {
    fail('INVALID_INPUT', 'maxReadBytes must be a finite positive integer');
  }
  return limit;
}

function resolveDirRoot(dirPath: string, label: string): string {
  const st = lstatSync(dirPath);
  if (st.isSymbolicLink() || !st.isDirectory()) {
    fail('NOT_ALLOWED', `${label} must be a real directory, not a symlink`);
  }
  return realpathSync(dirPath);
}

function assertDisjointRoots(intakeRoot: string, stagingRoot: string): void {
  const intakePrefix = intakeRoot.endsWith(sep) ? intakeRoot : intakeRoot + sep;
  const stagingPrefix = stagingRoot.endsWith(sep) ? stagingRoot : stagingRoot + sep;
  if (intakeRoot === stagingRoot || stagingRoot.startsWith(intakePrefix) || intakeRoot.startsWith(stagingPrefix)) {
    fail('INVALID_INPUT', 'intakeDir and stagingDir must be disjoint directories');
  }
}

/** Verify that targetPath resolves strictly inside rootDir (realpath + trailing separator, FM-008). */
export function assertContainedPath(rootDir: string, relativePath: string): string {
  if (relativePath === '' || relativePath.includes('\0')) {
    fail('INVALID_INPUT', 'relative path must be non-empty and free of NUL bytes');
  }
  const candidate = resolve(rootDir, relativePath);
  const rootPrefix = rootDir.endsWith(sep) ? rootDir : rootDir + sep;
  if (!candidate.startsWith(rootPrefix)) {
    fail('NOT_ALLOWED', `path "${relativePath}" escapes airgap root`);
  }
  return candidate;
}

function readDescriptorBounded(filePath: string, maxBytes: number): Uint8Array {
  const st = lstatSync(filePath);
  if (st.isSymbolicLink()) fail('NOT_ALLOWED', `symlink refused in airgap intake: "${filePath}"`);
  const noFollow = typeof constants.O_NOFOLLOW === 'number' ? constants.O_NOFOLLOW : 0;
  const fd = openSync(filePath, constants.O_RDONLY | noFollow);
  try {
    const fst = fstatSync(fd);
    if (!fst.isFile()) fail('NOT_ALLOWED', `non-regular file refused in airgap intake: "${filePath}"`);
    if (fst.size > maxBytes) fail('INVALID_INPUT', `file exceeds airgap read cap (${maxBytes} bytes)`);
    return drainFd(fd, maxBytes);
  } finally {
    closeSync(fd);
  }
}

function drainFd(fd: number, maxBytes: number): Uint8Array {
  const chunks: Buffer[] = [];
  let total = 0;
  const buf = Buffer.allocUnsafe(Math.min(READ_CHUNK_BYTES, maxBytes + 1));
  for (;;) {
    const n = readSync(fd, buf, 0, buf.length, null);
    if (n === 0) break;
    total += n;
    if (total > maxBytes) fail('INVALID_INPUT', `file exceeded airgap read cap (${maxBytes} bytes)`);
    chunks.push(Buffer.from(buf.subarray(0, n)));
  }
  return new Uint8Array(Buffer.concat(chunks, total));
}

function writeFileAtomicNoSymlink(targetPath: string, data: string | Uint8Array): void {
  assertNotSymlinkIfExists(targetPath);
  const dir = dirname(targetPath);
  const tmpPath = join(dir, `.${basename(targetPath)}.${randomBytes(6).toString('hex')}.tmp`);
  try {
    const fd = openSync(tmpPath, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, 0o600);
    try {
      writeFileSync(fd, data);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    renameSync(tmpPath, targetPath);
  } catch (err) {
    cleanupTmp(tmpPath);
    throw err;
  }
}

function assertNotSymlinkIfExists(targetPath: string): void {
  try {
    const st = lstatSync(targetPath);
    if (st.isSymbolicLink() || st.isDirectory()) {
      fail('NOT_ALLOWED', `refusing to write staging file over symlink or directory: "${targetPath}"`);
    }
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code !== 'ENOENT') throw err;
  }
}

function cleanupTmp(tmpPath: string): void {
  try {
    unlinkSync(tmpPath);
  } catch {
    // intentional-fallback: temp file may never have been created before failure
  }
}

function buildToolSet(requested: readonly string[] | undefined): ReadonlySet<string> {
  if (requested === undefined) return ALLOWED_AIRGAP_TOOLS;
  const set = new Set<string>();
  for (const name of requested) {
    if (!ALLOWED_AIRGAP_TOOLS.has(name)) {
      fail('NOT_ALLOWED', `tool "${name}" is not permitted inside the airgap boundary`);
    }
    set.add(name);
  }
  return set;
}

/**
 * Create a strict least-privilege airgap boundary enforcing read-only intake, write-only staging,
 * allowlisted tools only, and loopback-or-single-BYOK network access.
 */
export function createAirgapBoundary(policy: AirgapPolicy): AirgapBoundary {
  const intakeRoot = resolveDirRoot(policy.intakeDir, 'intakeDir');
  const stagingRoot = resolveDirRoot(policy.stagingDir, 'stagingDir');
  assertDisjointRoots(intakeRoot, stagingRoot);
  const maxReadBytes = assertFinitePositiveBytes(policy.maxReadBytes);
  const tools = buildToolSet(policy.allowedTools);

  return {
    intakeRoot,
    stagingRoot,
    maxReadBytes,
    assertToolAllowed(toolName: string): void {
      if (!tools.has(toolName)) {
        fail('NOT_ALLOWED', `tool "${toolName}" is blocked by the airgap policy`);
      }
    },
    assertEndpointAllowed(url: string): URL {
      return validateEndpointUrl(url, policy.network);
    },
    readIntakeBytes(relativePath: string): Uint8Array {
      const target = assertContainedPath(intakeRoot, relativePath);
      const real = realpathSync(target);
      assertContainedPath(intakeRoot, real.slice(intakeRoot.length + 1));
      return readDescriptorBounded(target, maxReadBytes);
    },
    writeStagingAtomic(relativePath: string, data: string | Uint8Array): string {
      const target = assertContainedPath(stagingRoot, relativePath);
      const parentReal = realpathSync(dirname(target));
      if (parentReal !== stagingRoot && !parentReal.startsWith(stagingRoot + sep)) {
        fail('NOT_ALLOWED', `staging parent escapes root: "${relativePath}"`);
      }
      writeFileAtomicNoSymlink(target, data);
      return target;
    },
  };
}
