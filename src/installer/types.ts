/**
 * Types and contracts for Sovereign Suite one-click signed desktop installer packaging
 * (schema: sovereign.installer.v1).
 */

/** Canonical schema tag for Sovereign desktop installer manifests. */
export const INSTALLER_SCHEMA_VERSION = 'sovereign.installer.v1';

/** Supported desktop OS and CPU architecture targets. */
export type InstallerTarget =
  | 'win32-x64'
  | 'darwin-arm64'
  | 'darwin-x64'
  | 'linux-x64'
  | 'linux-arm64';

/** Packaging container format for each desktop platform. */
export type InstallerPackageFormat = 'inno-exe' | 'macos-dmg' | 'linux-appimage';

/** Declarative external code-signing hook (references environment variables only; never embeds secrets). */
export interface InstallerSigningHook {
  readonly method: 'authenticode' | 'apple-codesign-notary' | 'gpg-detached';
  readonly requiredEnvVars: readonly string[];
  readonly commandTemplate: string;
  readonly verifyCommand: string;
}

/** Single staged artifact recorded inside an installer manifest. */
export interface InstallerArtifactEntry {
  readonly relativePath: string;
  readonly sha256: string;
  readonly bytes: number;
}

/** Deterministic build and verification manifest for a staged desktop installer bundle. */
export interface InstallerManifest {
  readonly schemaVersion: typeof INSTALLER_SCHEMA_VERSION;
  readonly appName: string;
  readonly packageName: string;
  readonly appVersion: string;
  readonly target: InstallerTarget;
  readonly packageFormat: InstallerPackageFormat;
  readonly nodeRuntimeRange: string;
  readonly loopbackHost: '127.0.0.1';
  readonly telemetryEnabled: false;
  readonly signingHook: InstallerSigningHook;
  readonly launcherFiles: readonly string[];
  readonly artifacts: readonly InstallerArtifactEntry[];
}

/** Options for generating a deterministic desktop installer plan. */
export interface BuildInstallerPlanOptions {
  readonly target: InstallerTarget;
  readonly appVersion: string;
  readonly appName?: string;
  readonly packageName?: string;
  readonly artifacts?: readonly InstallerArtifactEntry[];
}

/** Single failure reason recorded during fail-closed SHA256SUMS verification. */
export interface ChecksumFailure {
  readonly relativePath: string;
  readonly reason: 'MALFORMED_LINE' | 'UNSAFE_PATH' | 'DUPLICATE_PATH' | 'SYMLINK_REJECTED' | 'MISSING_FILE' | 'DIGEST_MISMATCH' | 'UNREADABLE_FILE';
  readonly detail: string;
}

/** Result of verifying a staged release directory against SHA256SUMS.txt. */
export interface ChecksumVerificationResult {
  readonly ok: boolean;
  readonly verifiedCount: number;
  readonly failures: readonly ChecksumFailure[];
}
