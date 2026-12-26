/**
 * Deterministic desktop installer plan builder, signing hook catalog, and
 * platform-native one-click launcher templates (Windows, macOS, Linux).
 */
import { fail } from '../core/errors.ts';
import {
  INSTALLER_SCHEMA_VERSION,
  type BuildInstallerPlanOptions,
  type InstallerManifest,
  type InstallerPackageFormat,
  type InstallerSigningHook,
  type InstallerTarget,
} from './types.ts';

/** All supported desktop installer targets. */
export const INSTALLER_TARGETS: readonly InstallerTarget[] = [
  'win32-x64',
  'darwin-arm64',
  'darwin-x64',
  'linux-x64',
  'linux-arm64',
];

const TARGET_SET: ReadonlySet<string> = new Set(INSTALLER_TARGETS);
const SAFE_SEMVER = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const DEFAULT_APP_NAME = 'Sovereign Accounting';
const DEFAULT_PACKAGE_NAME = 'sovereign-accounting';

const SIGNING_HOOKS: ReadonlyMap<InstallerTarget, InstallerSigningHook> = new Map<InstallerTarget, InstallerSigningHook>([
  [
    'win32-x64',
    {
      method: 'authenticode',
      requiredEnvVars: ['SIGN_WINDOWS_PFX_PATH', 'SIGN_WINDOWS_PFX_PASSWORD', 'SIGN_WINDOWS_TIMESTAMP_URL'],
      commandTemplate: 'signtool sign /fd SHA256 /tr "$SIGN_WINDOWS_TIMESTAMP_URL" /td SHA256 /f "$SIGN_WINDOWS_PFX_PATH" <artifact>',
      verifyCommand: 'signtool verify /pa /v <artifact>',
    },
  ],
  [
    'darwin-arm64',
    {
      method: 'apple-codesign-notary',
      requiredEnvVars: ['SIGN_APPLE_IDENTITY', 'SIGN_APPLE_NOTARY_PROFILE'],
      commandTemplate: 'codesign --deep --force --options runtime --timestamp --sign "$SIGN_APPLE_IDENTITY" <artifact> && xcrun notarytool submit <artifact> --keychain-profile "$SIGN_APPLE_NOTARY_PROFILE" --wait',
      verifyCommand: 'codesign --verify --deep --strict --verbose=2 <artifact> && spctl --assess --type execute <artifact>',
    },
  ],
  [
    'darwin-x64',
    {
      method: 'apple-codesign-notary',
      requiredEnvVars: ['SIGN_APPLE_IDENTITY', 'SIGN_APPLE_NOTARY_PROFILE'],
      commandTemplate: 'codesign --deep --force --options runtime --timestamp --sign "$SIGN_APPLE_IDENTITY" <artifact> && xcrun notarytool submit <artifact> --keychain-profile "$SIGN_APPLE_NOTARY_PROFILE" --wait',
      verifyCommand: 'codesign --verify --deep --strict --verbose=2 <artifact> && spctl --assess --type execute <artifact>',
    },
  ],
  [
    'linux-x64',
    {
      method: 'gpg-detached',
      requiredEnvVars: ['SIGN_GPG_KEY_ID'],
      commandTemplate: 'gpg --batch --yes --armor --detach-sign --local-user "$SIGN_GPG_KEY_ID" <artifact>',
      verifyCommand: 'gpg --verify <artifact>.asc <artifact>',
    },
  ],
  [
    'linux-arm64',
    {
      method: 'gpg-detached',
      requiredEnvVars: ['SIGN_GPG_KEY_ID'],
      commandTemplate: 'gpg --batch --yes --armor --detach-sign --local-user "$SIGN_GPG_KEY_ID" <artifact>',
      verifyCommand: 'gpg --verify <artifact>.asc <artifact>',
    },
  ],
]);

const PACKAGE_FORMATS: ReadonlyMap<InstallerTarget, InstallerPackageFormat> = new Map<InstallerTarget, InstallerPackageFormat>([
  ['win32-x64', 'inno-exe'],
  ['darwin-arm64', 'macos-dmg'],
  ['darwin-x64', 'macos-dmg'],
  ['linux-x64', 'linux-appimage'],
  ['linux-arm64', 'linux-appimage'],
]);

const LAUNCHER_FILES: ReadonlyMap<InstallerTarget, readonly string[]> = new Map<InstallerTarget, readonly string[]>([
  ['win32-x64', ['launch-sovereign.ps1', 'sovereign-accounting.iss']],
  ['darwin-arm64', ['SovereignAccounting.app/Contents/Info.plist', 'SovereignAccounting.app/Contents/MacOS/sovereign-launcher']],
  ['darwin-x64', ['SovereignAccounting.app/Contents/Info.plist', 'SovereignAccounting.app/Contents/MacOS/sovereign-launcher']],
  ['linux-x64', ['AppRun', 'sovereign-accounting.desktop']],
  ['linux-arm64', ['AppRun', 'sovereign-accounting.desktop']],
]);

/** Type guard checking whether a string is a supported InstallerTarget. */
export function isInstallerTarget(value: string): value is InstallerTarget {
  return typeof value === 'string' && value.length > 0 && TARGET_SET.has(value);
}

/** Returns the external code-signing hook descriptor for a target platform. */
export function getSigningHookForTarget(target: InstallerTarget): InstallerSigningHook {
  const hook = SIGNING_HOOKS.get(target);
  if (hook === undefined) fail('INVALID_INPUT', `Unsupported installer target: ${target}`);
  return hook;
}

/** Builds a deterministic desktop installer manifest for a target OS/architecture. */
export function buildInstallerPlan(options: BuildInstallerPlanOptions): InstallerManifest {
  if (!isInstallerTarget(options.target)) {
    fail('INVALID_INPUT', `Unsupported installer target: ${String(options.target)}`);
  }
  const version = options.appVersion.trim();
  if (!SAFE_SEMVER.test(version)) {
    fail('INVALID_INPUT', `Invalid semver appVersion for installer: ${options.appVersion}`);
  }
  const packageFormat = PACKAGE_FORMATS.get(options.target);
  const launcherFiles = LAUNCHER_FILES.get(options.target);
  if (packageFormat === undefined || launcherFiles === undefined) {
    fail('INVALID_INPUT', `Missing packaging metadata for target: ${options.target}`);
  }
  return {
    schemaVersion: INSTALLER_SCHEMA_VERSION,
    appName: options.appName?.trim() || DEFAULT_APP_NAME,
    packageName: options.packageName?.trim() || DEFAULT_PACKAGE_NAME,
    appVersion: version,
    target: options.target,
    packageFormat,
    nodeRuntimeRange: '>=24',
    loopbackHost: '127.0.0.1',
    telemetryEnabled: false,
    signingHook: getSigningHookForTarget(options.target),
    launcherFiles,
    artifacts: options.artifacts ?? [],
  };
}

function renderWindowsLauncherFiles(ver: string): ReadonlyMap<string, string> {
  const ps1 = [
    '# Sovereign Accounting One-Click Loopback Launcher (Windows)',
    '$ErrorActionPreference = "Stop"',
    '$root = Split-Path -Parent $MyInvocation.MyCommand.Path',
    '& node "$root\\app\\dist\\cli\\bin.js" ui --host 127.0.0.1 --open',
  ].join('\r\n') + '\r\n';
  const iss = [
    '; Inno Setup script for Sovereign Accounting (Infinite Systems LLC)',
    '[Setup]',
    'AppName=Sovereign Accounting',
    `AppVersion=${ver}`,
    'AppPublisher=Infinite Systems LLC',
    'DefaultDirName={localappdata}\\SovereignAccounting',
    'PrivilegesRequired=lowest',
    'OutputBaseFilename=SovereignAccounting-Setup-win32-x64',
    '[Files]',
    'Source: "launch-sovereign.ps1"; DestDir: "{app}"',
    '[Icons]',
    'Name: "{autoprograms}\\Sovereign Accounting"; Filename: "powershell.exe"; Parameters: "-NoProfile -ExecutionPolicy Bypass -File ""{app}\\launch-sovereign.ps1"""',
  ].join('\r\n') + '\r\n';
  return new Map<string, string>([['launch-sovereign.ps1', ps1], ['sovereign-accounting.iss', iss]]);
}

function renderDarwinLauncherFiles(ver: string): ReadonlyMap<string, string> {
  const plist = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0"><dict>',
    '  <key>CFBundleName</key><string>Sovereign Accounting</string>',
    '  <key>CFBundleIdentifier</key><string>org.infinitesystems.sovereign-accounting</string>',
    `  <key>CFBundleShortVersionString</key><string>${ver}</string>`,
    '  <key>CFBundleExecutable</key><string>sovereign-launcher</string>',
    '  <key>CFBundlePackageType</key><string>APPL</string>',
    '</dict></plist>',
  ].join('\n') + '\n';
  const sh = [
    '#!/usr/bin/env sh',
    'set -eu',
    'HERE="$(cd "$(dirname "$0")" && pwd)"',
    'exec node "$HERE/../Resources/app/dist/cli/bin.js" ui --host 127.0.0.1 --open',
  ].join('\n') + '\n';
  return new Map<string, string>([
    ['SovereignAccounting.app/Contents/Info.plist', plist],
    ['SovereignAccounting.app/Contents/MacOS/sovereign-launcher', sh],
  ]);
}

function renderLinuxLauncherFiles(ver: string): ReadonlyMap<string, string> {
  const appRun = [
    '#!/usr/bin/env sh',
    'set -eu',
    'HERE="$(cd "$(dirname "$0")" && pwd)"',
    'exec node "$HERE/app/dist/cli/bin.js" ui --host 127.0.0.1 --open',
  ].join('\n') + '\n';
  const desktop = [
    '[Desktop Entry]',
    'Type=Application',
    'Name=Sovereign Accounting',
    `X-AppImage-Version=${ver}`,
    'Exec=AppRun',
    'Categories=Office;Finance;',
    'Terminal=false',
  ].join('\n') + '\n';
  return new Map<string, string>([['AppRun', appRun], ['sovereign-accounting.desktop', desktop]]);
}

/** Generates platform-native one-click desktop launcher files keyed by relative path. */
export function renderLauncherFiles(
  target: InstallerTarget,
  appVersion: string,
): ReadonlyMap<string, string> {
  if (!isInstallerTarget(target)) fail('INVALID_INPUT', `Unsupported installer target: ${String(target)}`);
  const ver = appVersion.trim();
  if (!SAFE_SEMVER.test(ver)) fail('INVALID_INPUT', `Invalid semver appVersion: ${appVersion}`);
  if (target === 'win32-x64') return renderWindowsLauncherFiles(ver);
  if (target === 'darwin-arm64' || target === 'darwin-x64') return renderDarwinLauncherFiles(ver);
  return renderLinuxLauncherFiles(ver);
}
