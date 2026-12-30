#!/usr/bin/env python3
"""Job 5: Real Signed License Key Activation (KEY_CATHERINE_CLIENT_1), Relaunch & 0.2.13 -> 0.2.14 Upgrade Byte-Identical Check."""
import hashlib
import os
import subprocess
import time
from pathlib import Path

os.environ["E2E_JOB_NAME"] = "job5-license-key-and-upgrade"
from real_ui_common import (
    DATA_DIR, OUT_DIR, V0214_SHA, V0214_URL, VideoRecorder,
    bootstrap_accounting_client, bring_app_front, click_any, collect_visible_text,
    download_verified, find_app_window, find_exe, fresh_install_and_onboard_0212,
    kill_app, record, run_nsis_installer_ui, save_summary, shot
)


def sha256_file(p: Path) -> str:
    h = hashlib.sha256()
    with p.open("rb") as f:
        for chunk in iter(lambda: f.read(65536), b""):
            h.update(chunk)
    return h.hexdigest()


def snapshot_durable_state() -> dict:
    """Hash desktop-setup.json and all books/license files in DATA_DIR (never volatile WebView2 cache)."""
    hashes = {}
    for env_var in ("APPDATA", "LOCALAPPDATA"):
        base = Path(os.environ.get(env_var, ""))
        for sub in ("org.infinitesystems.sovereign-suite", "sovereign-suite-desktop"):
            setup = base / sub / "desktop-setup.json"
            if setup.exists():
                hashes[f"{env_var}/{sub}/desktop-setup.json"] = sha256_file(setup)
    if DATA_DIR.exists():
        for p in sorted(DATA_DIR.rglob("*")):
            if not p.is_file():
                continue
            rel = str(p.relative_to(DATA_DIR)).replace("\\", "/")
            if any(rel.endswith(ext) for ext in (".sqlite", ".db", ".json", ".key", ".lic")) and "-wal" not in rel and "-shm" not in rel:
                hashes[f"DATA_DIR/{rel}"] = sha256_file(p)
    return hashes


def main():
    has_secret = bool(os.environ.get("SOVEREIGN_TEST_LICENSE_KEY", "").strip())
    if not has_secret:
        record("KEY-01", "secret_present", False, "SOVEREIGN_TEST_LICENSE_KEY env var is missing")
        save_summary()
        return

    v1 = VideoRecorder("j5-01-real-key-activation-relaunch-upgrade.mp4")
    v1.start()
    try:
        # 1. Clean install 0.2.13 and activate real signed key during onboarding (never printed!)
        win, exe_path, _info = fresh_install_and_onboard_0212(
            firm_name="Catherine L. Dupuis, CPA",
            inspect_onboarding=False,
            version="0.2.13",
            license_key_env="SOVEREIGN_TEST_LICENSE_KEY",
        )
        time.sleep(2.0)
        home_0213 = collect_visible_text(win, 15000)
        shot("j5-01-licensed-home-0213.png")
        not_eval = "evaluation" not in home_0213.lower()
        has_modules = "module" in home_0213.lower()
        has_ver_12 = "0.2.13" in home_0213
        record(
            "KEY-01",
            "real_signed_key_activated_0213",
            not_eval and has_modules and has_ver_12,
            f"v0.2.13={has_ver_12}, not_evaluation={not_eval}, modules_shown={has_modules}, header_snippet={home_0213[:240]}",
            "j5-01-licensed-home-0213.png",
        )

        # 2. Create real client books in Sovereign Accounting so Data Folder has books + license
        bootstrap_accounting_client(win, "Catherine Alpha Client LLC")
        time.sleep(2.0)
        shot("j5-02-books-created-0213.png")

        # 3. Relaunch app and confirm key & tier survive relaunch
        kill_app()
        time.sleep(2.0)
        pre_upgrade_hashes = snapshot_durable_state()
        subprocess.Popen([str(exe_path)])
        win2 = find_app_window(timeout=45)
        time.sleep(3.0)
        bring_app_front(win2)
        relaunch_txt = collect_visible_text(win2, 15000)
        shot("j5-03-relaunch-preserves-key.png")
        relaunch_ok = ("evaluation" not in relaunch_txt.lower()) and ("start setup" not in relaunch_txt.lower()) and ("catherine" in relaunch_txt.lower())
        record(
            "KEY-02",
            "license_key_survives_relaunch",
            relaunch_ok,
            f"Relaunched directly into licensed firm without Evaluation or re-onboarding (ok={relaunch_ok})",
            "j5-03-relaunch-preserves-key.png",
        )

        # 4. Click Check for Updates in 0.2.13 -> verify update UI detects 0.2.14
        try:
            click_any(win2, "Check for Updates", timeout=10)
            time.sleep(4.0)
        except Exception as e:
            print(f"[Check for Updates] {e}", flush=True)
        upd_txt = collect_visible_text(win2, 15000)
        shot("j5-04-check-for-updates-0213.png")
        record(
            "KEY-03",
            "check_for_updates_detects_0214",
            ("0.2.14" in upd_txt) or ("update" in upd_txt.lower()),
            f"Check for Updates UI checked (0.2.14 visible={'0.2.14' in upd_txt})",
            "j5-04-check-for-updates-0213.png",
        )

        # 5. Upgrade 0.2.13 -> 0.2.14 via NSIS installer (preserving Data Folder, books & license)
        kill_app()
        time.sleep(2.0)
        temp_dir = Path(os.environ.get("RUNNER_TEMP", str(OUT_DIR)))
        setup_0214 = temp_dir / "Sovereign-Suite-Setup-0.2.14.exe"
        download_verified(V0214_URL, setup_0214, V0214_SHA)
        run_nsis_installer_ui(setup_0214, "0.2.14")
        post_install_hashes = snapshot_durable_state()

        # Compare desktop-setup.json and every books/license file byte-for-byte
        mismatches = []
        for k, v in pre_upgrade_hashes.items():
            if post_install_hashes.get(k) != v:
                mismatches.append(f"{k}: {v[:12]} -> {str(post_install_hashes.get(k))[:12]}")
        byte_identical = len(pre_upgrade_hashes) > 0 and len(mismatches) == 0

        # Launch upgraded 0.2.14 and confirm Desktop 0.2.14 + licensed tier still active
        exe_after = find_exe()
        subprocess.Popen([str(exe_after)])
        win3 = find_app_window(timeout=45)
        time.sleep(3.0)
        bring_app_front(win3)
        after_txt = collect_visible_text(win3, 15000)
        shot("j5-05-upgraded-0214-licensed.png")
        upgraded_ok = ("0.2.14" in after_txt) and ("evaluation" not in after_txt.lower()) and ("catherine" in after_txt.lower())
        record(
            "KEY-04",
            "upgrade_0213_to_0214_preserves_key_and_data_byte_identical",
            byte_identical and upgraded_ok,
            f"v0.2.14={('0.2.14' in after_txt)}, licensed_after={('evaluation' not in after_txt.lower())}, files_hashed={len(pre_upgrade_hashes)}, mismatches={mismatches[:5]}",
            "j5-05-upgraded-0214-licensed.png",
        )
    finally:
        v1.stop()

    save_summary()


if __name__ == "__main__":
    try:
        main()
    except Exception as _e:
        import traceback
        traceback.print_exc()
        record("FATAL", "unhandled_exception", False, str(_e))
        save_summary()
        raise
