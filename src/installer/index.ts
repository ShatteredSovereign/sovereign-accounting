/**
 * One-click signed desktop installer packaging & fail-closed SHA256SUMS verification
 * (sovereign.installer.v1).
 */
export { computeFileSha256Safe, createReleaseChecksums, verifyReleaseChecksums } from './checksums.ts';
export {
  INSTALLER_TARGETS,
  buildInstallerPlan,
  getSigningHookForTarget,
  isInstallerTarget,
  renderLauncherFiles,
} from './manifest.ts';
export {
  INSTALLER_SCHEMA_VERSION,
  type BuildInstallerPlanOptions,
  type ChecksumFailure,
  type ChecksumVerificationResult,
  type InstallerArtifactEntry,
  type InstallerManifest,
  type InstallerPackageFormat,
  type InstallerSigningHook,
  type InstallerTarget,
} from './types.ts';
