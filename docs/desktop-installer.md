# One-Click Signed Desktop Installer Packaging

Sovereign Accounting ships a deterministic, zero-dependency desktop installer staging and verification module (`src/installer/`, exported as `sovereign-accounting/installer`) plus a runnable CLI packager (`npm run package:installer`).

## Supported Targets

| Target | Format | Launcher Artifacts | Code-Signing Hook |
| --- | --- | --- | --- |
| `win32-x64` | Inno Setup (`.exe`) | `launch-sovereign.ps1`, `sovereign-accounting.iss` | Windows Authenticode (`signtool`) |
| `darwin-arm64` / `darwin-x64` | macOS `.app` / `.dmg` | `SovereignAccounting.app/Contents/Info.plist`, `sovereign-launcher` | Apple `codesign` + `xcrun notarytool` |
| `linux-x64` / `linux-arm64` | AppImage | `AppRun`, `sovereign-accounting.desktop` | GPG detached ASCII signature (`gpg --detach-sign`) |

## Staging a Bundle Locally

```bash
npm run build
npm run package:installer -- --target linux-x64 --out /tmp/sovereign-stage-linux
```

The packager:
1. Generates platform-native one-click loopback launcher files (always bound to `127.0.0.1`, zero telemetry).
2. Computes root-contained, symlink-rejecting SHA-256 digests (`SHA256SUMS.txt`).
3. Writes a deterministic `installer-manifest.json` (`sovereign.installer.v1`).
4. Runs fail-closed verification of `SHA256SUMS.txt` before exiting `0`.

## External Signing Hooks & Known Limits

Signing certificates are **never** stored in this repository. Operators supply signing credentials at release time via environment variables:
- **Windows Authenticode:** `SIGN_WINDOWS_PFX_PATH`, `SIGN_WINDOWS_PFX_PASSWORD`, `SIGN_WINDOWS_TIMESTAMP_URL`
- **macOS Developer ID & Notarization:** `SIGN_APPLE_IDENTITY`, `SIGN_APPLE_NOTARY_PROFILE`
- **Linux GPG:** `SIGN_GPG_KEY_ID`

Until those external certificates/profiles are provisioned in the release environment, the staging script and CI workflow produce unsigned, checksum-verified staging bundles (`SHA256SUMS.txt` + `installer-manifest.json`).

## Clean Alpha Windows `.exe`

`installer/windows/` holds the self-contained Sovereign Suite installer: pinned module lockfile, hidden launcher, `START-HERE.txt`, and the Inno Setup script. `.github/workflows/build-windows-installer.yml` builds `Sovereign-Suite-Setup-0.2.0.exe` on `windows-latest` for `workflow_dispatch` and `installer-v*` tags. The existing `npm run package:installer` staging path is unchanged.
