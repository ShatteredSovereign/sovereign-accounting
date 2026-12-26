#!/usr/bin/env node
/**
 * Stages a deterministic desktop installer bundle (Windows, macOS, or Linux),
 * writes installer-manifest.json and SHA256SUMS.txt, and verifies all checksums fail-closed.
 *
 * Usage:
 *   npm run build && npm run package:installer -- --target linux-x64 --out /tmp/sov-stage
 */
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  INSTALLER_TARGETS,
  buildInstallerPlan,
  createReleaseChecksums,
  isInstallerTarget,
  renderLauncherFiles,
  verifyReleaseChecksums,
} from '../dist/installer/index.js';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

function parseArgs(argv) {
  const out = { target: '', outDir: '' };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--target' && argv[i + 1]) {
      out.target = argv[i + 1];
      i += 1;
    } else if (arg === '--out' && argv[i + 1]) {
      out.outDir = argv[i + 1];
      i += 1;
    }
  }
  return out;
}

function main() {
  const { target, outDir } = parseArgs(process.argv.slice(2));
  if (!isInstallerTarget(target)) {
    console.error(`Invalid or missing --target. Expected one of: ${INSTALLER_TARGETS.join(', ')}`);
    process.exit(1);
  }
  if (!outDir) {
    console.error('Missing --out <staging-dir>');
    process.exit(1);
  }
  const pkg = JSON.parse(readFileSync(join(REPO_ROOT, 'package.json'), 'utf8'));
  const stageDir = resolve(outDir);
  mkdirSync(stageDir, { recursive: true });

  const launcherFiles = renderLauncherFiles(target, pkg.version);
  const stagedRelPaths = [];
  for (const [relPath, contents] of launcherFiles.entries()) {
    const dest = join(stageDir, relPath);
    mkdirSync(dirname(dest), { recursive: true });
    writeFileSync(dest, contents, 'utf8');
    if (relPath === 'AppRun' || relPath.endsWith('sovereign-launcher')) {
      chmodSync(dest, 0o755);
    }
    stagedRelPaths.push(relPath);
  }

  const { checksumsText, artifacts } = createReleaseChecksums(stageDir, stagedRelPaths);
  const manifest = buildInstallerPlan({
    target,
    appVersion: pkg.version,
    packageName: pkg.name,
    artifacts,
  });
  writeFileSync(join(stageDir, 'installer-manifest.json'), JSON.stringify(manifest, null, 2) + '\n', 'utf8');
  writeFileSync(join(stageDir, 'SHA256SUMS.txt'), checksumsText, 'utf8');

  const check = verifyReleaseChecksums(stageDir, checksumsText);
  if (!check.ok) {
    console.error('SHA256SUMS verification failed:', JSON.stringify(check.failures, null, 2));
    process.exit(1);
  }

  console.log(
    JSON.stringify(
      {
        staged: true,
        target,
        appVersion: pkg.version,
        stageDir,
        verifiedArtifacts: check.verifiedCount,
        signingMethod: manifest.signingHook.method,
        requiredSigningEnvVars: manifest.signingHook.requiredEnvVars,
      },
      null,
      2,
    ),
  );
}

main();
