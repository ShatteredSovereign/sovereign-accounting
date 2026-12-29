/**
 * Version, checksum and publication contract for Windows installer releases.
 * Public installer releases mirror the desktop installer. An executable already
 * attached for the same version is authoritative and is never overwritten.
 */
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import {
  closeSync, constants, fstatSync, fsyncSync, lstatSync, mkdtempSync, openSync,
  readSync, realpathSync, readdirSync, renameSync, rmSync, writeFileSync, appendFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const DEFAULT_TAG = 'installer-v0.2.0';
const TAG = /^installer-v((?:0|[1-9][0-9]{0,4})\.(?:0|[1-9][0-9]{0,4})\.(?:0|[1-9][0-9]{0,4}))$/;
const MAX_EXE_BYTES = 2 * 1024 * 1024 * 1024 - 1; // GitHub release asset limit.
const MAX_SUM_BYTES = 4096;
const REPO = /^[A-Za-z0-9][A-Za-z0-9_.-]*\/[A-Za-z0-9_.-]+$/;

/**
 * @typedef {Record<string, string | undefined>} Env
 * @typedef {{tag: string, version: string, exe: string}} Installer
 * @typedef {{size: number, sha256: string}} FileInfo
 * @typedef {{id: number, name: string, size: number, state: string, digest?: string | null}} Asset
 * @typedef {{status: number, stdout: Buffer, stderr: string}} Result
 * @typedef {(args: string[], outputFile?: string) => Result} Gh
 */

/**
 * Both workflow jobs resolve the same target: tag ref, then manual input, then
 * the historical default used by pull request builds.
 * @param {Env} env
 * @returns {Installer}
 */
export function resolveInstaller(env) {
  let tag = DEFAULT_TAG;
  if (env.GITHUB_REF_TYPE === 'tag') {
    tag = env.GITHUB_REF_NAME ?? '';
  } else if (env.GITHUB_EVENT_NAME === 'workflow_dispatch' && env.INPUT_RELEASE_TAG) {
    tag = env.INPUT_RELEASE_TAG;
  }
  const match = TAG.exec(tag);
  const version = match?.[1];
  if (version === undefined || version.split('.').some((part) => Number(part) > 65535)) {
    throw new Error('Installer tag must be installer-vMAJOR.MINOR.PATCH with numeric components from 0 to 65535');
  }
  return { tag, version, exe: 'Sovereign-Suite-Setup-' + version + '.exe' };
}

/** @param {string} hash @param {Installer} info */
function manifest(hash, info) {
  return hash + '  ' + info.exe + '\n';
}

/**
 * @param {string} dir
 */
function requireDirectory(dir) {
  const st = lstatSync(dir);
  if (st.isSymbolicLink() || !st.isDirectory()) throw new Error('Not a regular installer directory: ' + dir);
}

/** @param {string} path @param {import('node:fs').Stats} before @param {import('node:fs').Stats} st */
function assertSameFile(path, before, st) {
  if (!st.isFile() || st.ino !== before.ino || st.dev !== before.dev) throw new Error('File changed or is not regular: ' + path);
}

/**
 * Read once through a descriptor so hashing and size checks refer to the same file.
 * @param {string} path
 * @param {number} limit
 * @param {boolean} [collect]
 */
function readRegular(path, limit, collect = false) {
  const before = lstatSync(path);
  if (before.isSymbolicLink() || !before.isFile()) throw new Error('Not a regular file: ' + path);
  const flags = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);
  const fd = openSync(path, flags);
  try {
    const st = fstatSync(fd);
    assertSameFile(path, before, st);
    if (st.size <= 0 || st.size > limit) throw new Error('Invalid file size: ' + path);
    const hash = createHash('sha256');
    const buffer = Buffer.alloc(64 * 1024);
    /** @type {Buffer[]} */
    const chunks = [];
    let size = 0;
    for (;;) {
      const n = readSync(fd, buffer, 0, buffer.length, null);
      if (n === 0) break;
      size += n;
      if (size > limit) throw new Error('File exceeds size limit: ' + path);
      hash.update(buffer.subarray(0, n));
      if (collect) chunks.push(Buffer.from(buffer.subarray(0, n)));
    }
    if (size !== st.size) throw new Error('File changed while reading: ' + path);
    return { size, sha256: hash.digest('hex'), text: Buffer.concat(chunks).toString('utf8') };
  } finally {
    closeSync(fd);
  }
}

/**
 * @param {string} text
 * @param {string} hash
 * @param {Installer} info
 */
function checkManifest(text, hash, info) {
  const normalized = text.replace(/\r\n/g, '\n');
  const expected = manifest(hash, info);
  if (normalized !== expected && normalized !== expected.slice(0, -1)) {
    throw new Error('Checksum manifest does not match ' + info.exe);
  }
}

/**
 * @param {string} dir
 * @param {string} contents
 */
function writeManifest(dir, contents) {
  requireDirectory(dir);
  const tempDir = mkdtempSync(join(dir, '.checksum-'));
  try {
    const temp = join(tempDir, 'SHA256SUMS.txt');
    const fd = openSync(temp, 'wx', 0o644);
    try {
      writeFileSync(fd, contents, 'utf8');
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    renameSync(temp, join(dir, 'SHA256SUMS.txt'));
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
}

/**
 * @param {string} dir
 * @param {Installer} info
 * @param {boolean} includeManifest
 */
function checkBundleNames(dir, info, includeManifest) {
  requireDirectory(dir);
  const actual = readdirSync(dir).sort();
  const expected = [info.exe, ...(includeManifest ? ['SHA256SUMS.txt'] : [])].sort();
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    throw new Error('Expected only ' + expected.join(' and ') + ' in ' + dir + '; found ' + JSON.stringify(actual));
  }
}

/**
 * Generate a checksum from the executable for this version.
 * @param {string} dir
 * @param {Installer} info
 */
export function writeChecksum(dir, info) {
  checkBundleNames(dir, info, false);
  const file = readRegular(join(dir, info.exe), MAX_EXE_BYTES);
  const text = manifest(file.sha256, info);
  writeManifest(dir, text);
  return text;
}

/**
 * Refuse to publish artifacts that belong to another version or were altered.
 * @param {string} dir
 * @param {Installer} info
 * @returns {FileInfo}
 */
export function verifyBundle(dir, info) {
  checkBundleNames(dir, info, true);
  const file = readRegular(join(dir, info.exe), MAX_EXE_BYTES);
  const sums = readRegular(join(dir, 'SHA256SUMS.txt'), MAX_SUM_BYTES, true);
  checkManifest(sums.text, file.sha256, info);
  return { size: file.size, sha256: file.sha256 };
}

/** @type {Gh} */
export const runGh = (args, outputFile) => {
  const fd = outputFile === undefined ? undefined : openSync(outputFile, 'wx', 0o600);
  try {
    const result = spawnSync('gh', args, {
      shell: false,
      timeout: 600000,
      maxBuffer: 16 * 1024 * 1024,
      stdio: ['ignore', fd ?? 'pipe', 'pipe'],
    });
    if (result.error) throw result.error;
    if (result.status === null) throw new Error('gh terminated without an exit status');
    return {
      status: result.status,
      stdout: result.stdout ?? Buffer.alloc(0),
      stderr: result.stderr?.toString('utf8') ?? '',
    };
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
};

/** @param {Result} result @param {string} action */
function requireSuccess(result, action) {
  if (result.status !== 0) throw new Error(action + ' failed (gh exit ' + String(result.status) + '): ' + result.stderr.trim());
  return result.stdout;
}

/**
 * @param {unknown} value
 * @returns {Record<string, unknown>}
 */
function record(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new Error('Malformed GitHub response');
  return /** @type {Record<string, unknown>} */ (value);
}

/** @param {unknown} n @returns {n is number} */
function positiveId(n) {
  return typeof n === 'number' && Number.isSafeInteger(n) && n > 0;
}

/**
 * Only an explicit HTTP 404 means the release does not exist.
 * @param {Gh} gh @param {string} repo @param {Installer} info
 */
function findRelease(gh, repo, info) {
  const result = gh(['api', '--include', 'repos/' + repo + '/releases/tags/' + info.tag]);
  const text = result.stdout.toString('utf8');
  const status = /^HTTP\/\S+ ([0-9]{3})(?:[ \r\n]|$)/.exec(text)?.[1];
  if (status === '404') return null;
  requireSuccess(result, 'Read release ' + info.tag);
  if (status !== '200') throw new Error('Unexpected GitHub response while reading ' + info.tag);
  const separator = /\r?\n\r?\n/.exec(text);
  if (separator === null) throw new Error('Malformed GitHub HTTP response');
  const release = record(JSON.parse(text.slice(separator.index + separator[0].length)));
  if (!positiveId(release.id)) throw new Error('Malformed release id');
  if (release.tag_name !== info.tag) throw new Error('GitHub returned a release for a different tag');
  if (release.draft !== false) throw new Error('Refusing to modify a draft or unknown release state');
  return release.id;
}

/**
 * @param {Gh} gh @param {string} repo @param {number} releaseId @param {Installer} info
 */
function listAssets(gh, repo, releaseId, info) {
  /** @type {Map<string, Asset>} */
  const assets = new Map();
  for (let page = 1; page <= 11; page += 1) {
    const out = requireSuccess(
      gh(['api', 'repos/' + repo + '/releases/' + String(releaseId) + '/assets?per_page=100&page=' + String(page)]),
      'List release assets',
    );
    const rows = /** @type {unknown} */ (JSON.parse(out.toString('utf8')));
    if (!Array.isArray(rows)) throw new Error('Malformed release asset list');
    for (const row of rows) {
      const asset = parseAsset(row);
      if (assets.has(asset.name)) throw new Error('Duplicate release asset: ' + asset.name);
      assertAllowedAsset(asset.name, info);
      assets.set(asset.name, asset);
    }
    if (rows.length < 100) return assets;
  }
  throw new Error('Release asset list exceeded the pagination limit');
}

/** @param {unknown} value @returns {Asset} */
function parseAsset(value) {
  const a = record(value);
  if (!positiveId(a.id) || typeof a.name !== 'string' || typeof a.state !== 'string'
      || typeof a.size !== 'number' || !Number.isSafeInteger(a.size) || a.size < 0) {
    throw new Error('Malformed release asset');
  }
  if (a.digest !== undefined && a.digest !== null && typeof a.digest !== 'string') {
    throw new Error('Malformed release asset digest');
  }
  return { id: a.id, name: a.name, size: a.size, state: a.state, digest: a.digest ?? null };
}

/** @param {string} name @param {Installer} info */
function assertAllowedAsset(name, info) {
  if (name === info.exe || name === info.exe + '.sha256' || name === 'SHA256SUMS.txt') return;
  const lower = name.toLowerCase();
  if (lower.endsWith('.exe') || lower.endsWith('.msi') || lower.startsWith('sovereign-suite-setup-')
      || lower === 'sha256sums.txt') {
    throw new Error('Release ' + info.tag + ' contains a conflicting asset: ' + name + '. Review it manually before rerunning.');
  }
}

/**
 * @param {Gh} gh @param {string} repo @param {Asset} asset
 * @param {string} dir @param {number} limit
 */
function downloadAsset(gh, repo, asset, dir, limit) {
  if (asset.state !== 'uploaded' || asset.size <= 0 || asset.size > limit) {
    throw new Error('Invalid release asset state or size: ' + asset.name);
  }
  const outDir = mkdtempSync(join(dir, 'asset-'));
  const path = join(outDir, 'content');
  requireSuccess(
    gh(['api', 'repos/' + repo + '/releases/assets/' + String(asset.id), '-H', 'Accept: application/octet-stream'], path),
    'Download ' + asset.name,
  );
  const file = readRegular(path, limit, limit === MAX_SUM_BYTES);
  verifyMetadata(asset, file);
  return file;
}

/** @param {Asset | undefined} asset @param {FileInfo} file */
function verifyMetadata(asset, file) {
  if (asset === undefined) throw new Error('Expected release asset is missing');
  if (asset.state !== 'uploaded' || asset.size !== file.size) {
    throw new Error('Release asset size or state mismatch: ' + asset.name);
  }
  if (asset.digest !== undefined && asset.digest !== null && asset.digest !== 'sha256:' + file.sha256) {
    throw new Error('Release asset digest mismatch: ' + asset.name);
  }
}

/** @param {string} text @returns {FileInfo} */
function textInfo(text) {
  return { size: Buffer.byteLength(text), sha256: createHash('sha256').update(text).digest('hex') };
}

/** @typedef {{gh: Gh, repo: string, info: Installer, dir: string, temp: string}} Context */

/** @param {Context} ctx @param {string[]} files */
function upload(ctx, files) {
  // Never use --clobber: a concurrent upload must fail rather than replace an asset.
  requireSuccess(
    ctx.gh(['release', 'upload', ctx.info.tag, ...files, '--repo', ctx.repo]),
    'Upload release assets',
  );
}

/** @param {Context} ctx @param {FileInfo} file */
function addChecksum(ctx, file) {
  const dir = mkdtempSync(join(ctx.temp, 'sums-'));
  const text = manifest(file.sha256, ctx.info);
  writeManifest(dir, text);
  upload(ctx, [join(dir, 'SHA256SUMS.txt')]);
  return textInfo(text);
}

/**
 * Preserve an executable already attached for this version, normally the
 * mirrored desktop installer.
 * @param {Context} ctx @param {Map<string, Asset>} assets @param {Asset} exe @param {FileInfo} local
 */
function preserveExisting(ctx, assets, exe, local) {
  const file = downloadAsset(ctx.gh, ctx.repo, exe, ctx.temp, MAX_EXE_BYTES);
  /** @type {Map<string, FileInfo>} */
  const checks = new Map();
  for (const name of [ctx.info.exe + '.sha256', 'SHA256SUMS.txt']) {
    const asset = assets.get(name);
    if (asset === undefined) continue;
    const sum = downloadAsset(ctx.gh, ctx.repo, asset, ctx.temp, MAX_SUM_BYTES);
    checkManifest(sum.text, file.sha256, ctx.info);
    checks.set(name, textInfo(sum.text));
  }
  if (checks.size === 0) checks.set('SHA256SUMS.txt', addChecksum(ctx, file));
  console.log(file.sha256 === local.sha256
    ? 'Existing ' + ctx.info.exe + ' is identical; preserving it.'
    : 'Preserving the existing ' + ctx.info.exe + ' already attached to ' + ctx.info.tag + '.');
  return { file, checks };
}

/** @param {Context} ctx @param {Map<string, Asset>} assets @param {FileInfo} local */
function publishToExisting(ctx, assets, local) {
  const exe = assets.get(ctx.info.exe);
  if (exe !== undefined) return preserveExisting(ctx, assets, exe, local);
  if (assets.has('SHA256SUMS.txt') || assets.has(ctx.info.exe + '.sha256')) {
    throw new Error('Release ' + ctx.info.tag + ' has a checksum but no ' + ctx.info.exe + '; review it manually before rerunning.');
  }
  upload(ctx, [join(ctx.dir, ctx.info.exe)]);
  const checks = new Map([['SHA256SUMS.txt', addChecksum(ctx, local)]]);
  return { file: local, checks };
}

/** @param {Context} ctx @param {FileInfo} local */
function publishVerified(ctx, local) {
  const { gh, repo, info, dir } = ctx;
  const releaseId = findRelease(gh, repo, info);
  /** @type {{file: FileInfo, checks: Map<string, FileInfo>}} */
  let published;
  if (releaseId === null) {
    requireSuccess(gh([
      'release', 'create', info.tag, join(dir, info.exe), join(dir, 'SHA256SUMS.txt'),
      '--prerelease', '--title', info.tag,
      '--notes', 'Sovereign Suite Clean Alpha Windows installer (' + info.tag + ').',
      '--repo', repo,
    ]), 'Create release');
    published = { file: local, checks: new Map([['SHA256SUMS.txt', textInfo(manifest(local.sha256, info))]]) };
  } else {
    published = publishToExisting(ctx, listAssets(gh, repo, releaseId, info), local);
  }

  const finalId = findRelease(gh, repo, info);
  if (finalId === null || (releaseId !== null && finalId !== releaseId)) {
    throw new Error('Release disappeared or changed during publication: ' + info.tag);
  }
  const finalAssets = listAssets(gh, repo, finalId, info);
  verifyMetadata(finalAssets.get(info.exe), published.file);
  for (const [name, check] of published.checks) verifyMetadata(finalAssets.get(name), check);
  // Catch a second, unexpected checksum added concurrently.
  const finalChecksums = [...finalAssets.keys()].filter((name) => name === 'SHA256SUMS.txt' || name === info.exe + '.sha256');
  if (finalChecksums.length !== published.checks.size) {
    throw new Error('Release checksums changed during publication: ' + info.tag);
  }
  console.log('Verified ' + info.tag + ': ' + manifest(published.file.sha256, info).trim());
}

/**
 * @param {Env} env @param {string} [dir] @param {Gh} [gh]
 */
export function publishInstaller(env, dir = 'dist-installer', gh = runGh) {
  const info = resolveInstaller(env);
  if (env.GITHUB_EVENT_NAME !== 'push' && env.GITHUB_EVENT_NAME !== 'workflow_dispatch') {
    throw new Error('Publishing is only allowed for tag pushes and manual dispatch');
  }
  if (env.GITHUB_EVENT_NAME === 'push' && env.GITHUB_REF_TYPE !== 'tag') {
    throw new Error('Publishing a push requires an installer tag');
  }
  const repo = env.GH_REPO ?? '';
  if (!REPO.test(repo) || /\/\.{1,2}$/.test(repo)) throw new Error('Invalid GH_REPO');
  const local = verifyBundle(dir, info);
  const temp = mkdtempSync(join(tmpdir(), 'installer-publish-'));
  try {
    publishVerified({ gh, repo, info, dir, temp }, local);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

function main() {
  const command = process.argv[2];
  const dir = process.argv[3] ?? 'dist-installer';
  const info = resolveInstaller(process.env);
  if (command === 'resolve') {
    const lines = ['tag=' + info.tag, 'version=' + info.version, 'exe=' + info.exe, ''].join('\n');
    if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, lines);
    process.stdout.write(lines);
  } else if (command === 'checksum') {
    process.stdout.write(writeChecksum(dir, info));
  } else if (command === 'publish') {
    publishInstaller(process.env, dir);
  } else {
    throw new Error('Usage: release-assets.mjs resolve|checksum|publish [directory]');
  }
}

const entry = process.argv[1];
if (entry !== undefined && realpathSync(resolve(entry)) === realpathSync(fileURLToPath(import.meta.url))) {
  try {
    main();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
