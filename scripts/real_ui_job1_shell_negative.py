#!/usr/bin/env python3
"""Job 1: Deepened Shell Verification — REQ-12 (Multi-PC Join Existing Firm) & REQ-13 (Offline 6-digit TOTP 2FA)."""
import json
import os
import re
import shutil
import subprocess
import sys
import time
from pathlib import Path
import uiautomation as auto

os.environ["E2E_JOB_NAME"] = "job1-shell-auth-join"
from real_ui_common import (
    DATA_DIR, OUT_DIR, TARGET_VERSION, V0214_SHA, V0214_URL, VideoRecorder,
    bring_app_front, check_window_border_color, click_any, click_ctrl,
    collect_visible_text, download_verified, find_app_window, find_ctrl,
    find_exe, kill_app, record, run_nsis_installer_ui, save_summary,
    set_edit, shot, summary
)


def main():
    v1 = VideoRecorder("j1-01-shell-totp-2fa-and-join-firm.mp4")
    v1.start()
    try:
        # Clean state & install v0.2.14
        kill_app()
        if DATA_DIR.exists():
            shutil.rmtree(DATA_DIR, ignore_errors=True)
        for env_var in ("APPDATA", "LOCALAPPDATA"):
            base = Path(os.environ.get(env_var, ""))
            for sub in ("org.infinitesystems.sovereign-suite", "sovereign-suite-desktop", "SovereignSuite"):
                p = base / sub
                if p.exists():
                    shutil.rmtree(p, ignore_errors=True)

        temp_dir = Path(os.environ.get("RUNNER_TEMP", str(OUT_DIR)))
        exe_setup = temp_dir / f"Sovereign-Suite-Setup-{TARGET_VERSION}.exe"
        download_verified(V0214_URL, exe_setup, V0214_SHA)
        run_nsis_installer_ui(exe_setup, TARGET_VERSION)
        exe_path = find_exe()
        if not exe_path.exists():
            raise RuntimeError(f"Installed exe not found at {exe_path}")

        # Launch & complete onboarding WITH real offline 6-digit TOTP 2FA enabled (REQ-13)
        subprocess.Popen([str(exe_path)])
        win = find_app_window(timeout=45)
        time.sleep(2.0)
        bring_app_front(win)

        click_any(win, "Start setup", exact=True, timeout=15)
        time.sleep(0.8)
        cb = find_ctrl(win, control_types=("CheckBoxControl",), timeout=10)
        click_ctrl(cb)
        time.sleep(0.4)
        click_any(win, "I accept", exact=True, timeout=10)
        time.sleep(0.8)

        click_any(win, "Set up solo or main firm computer", exact=False, timeout=10)
        time.sleep(0.8)

        folder_edit = find_ctrl(win, control_types=("EditControl",), timeout=10)
        set_edit(folder_edit, str(DATA_DIR), use_keys=True)
        time.sleep(0.4)
        click_any(win, "Use this folder", exact=True, timeout=10)
        time.sleep(0.8)

        click_any(win, "Start evaluation", exact=True, timeout=10)
        time.sleep(1.0)

        # Step 6: Partner Profile + Enable Offline 2FA (REQ-13)
        partner_edit = find_ctrl(win, control_types=("EditControl",), timeout=10)
        set_edit(partner_edit, "Morgan Thibodeaux, CPA", use_keys=True)
        time.sleep(0.4)

        totp_cb = find_ctrl(win, control_types=("CheckBoxControl",), automation_id="enable-totp", timeout=8)
        click_ctrl(totp_cb)
        time.sleep(1.0)

        totp_txt = collect_visible_text(win, 15000)
        shot("j1-01-totp-2fa-setup.png")

        # Extract the live 6-digit TOTP code & Base32 secret rendered in UI
        m_code = re.search(r"\b(\d{6})\b", totp_txt)
        code_val = m_code.group(1) if m_code else ""
        totp_input = find_ctrl(win, control_types=("EditControl",), automation_id="totp-code", timeout=8)
        if code_val:
            set_edit(totp_input, code_val, use_keys=True)
            time.sleep(0.5)
        shot("j1-02-totp-code-entered.png")
        click_any(win, "Finish setup", exact=True, timeout=10)
        time.sleep(2.5)

        home_txt = collect_visible_text(win, 15000)
        shot("j1-03-home-after-totp.png")

        # Verify partner.json persisted totpSecret on disk AND home shows Morgan Thibodeaux, CPA
        partner_json = DATA_DIR / "partner.json"
        p_data = json.loads(partner_json.read_text(encoding="utf-8")) if partner_json.exists() else {}
        totp_saved = bool(p_data.get("totpSecret")) and len(str(p_data.get("totpSecret", ""))) >= 16
        entered_home = ("Morgan Thibodeaux" in home_txt) and ("Desktop 0.2.14" in home_txt)

        # Relaunch to check if 2FA unlock / login gate appears or persists
        kill_app()
        time.sleep(1.5)
        subprocess.Popen([str(exe_path)])
        win2 = find_app_window(timeout=45)
        time.sleep(2.5)
        bring_app_front(win2)
        relaunch_txt = collect_visible_text(win2, 15000)
        shot("j1-04-relaunch-with-totp.png")
        # Note whether relaunch prompted for TOTP or bypassed straight to Home
        relaunch_asked_2fa = any(k in relaunch_txt.lower() for k in ("6-digit", "authenticator", "unlock", "verify code", "totp"))
        record(
            "REQ-13",
            "offline_totp_2fa_setup_and_relaunch",
            bool(code_val) and totp_saved and entered_home and relaunch_asked_2fa,
            f"6-digit setup confirmed={bool(code_val)}, totpSecret persisted={totp_saved}, entered_home={entered_home}, relaunch_prompts_2fa={relaunch_asked_2fa}",
            "j1-04-relaunch-with-totp.png",
        )

        # REQ-12: Simulate 2nd firm PC joining existing shared DATA_DIR!
        # Delete ONLY desktop-setup.json (local PC pointer), keep shared DATA_DIR intact
        kill_app()
        time.sleep(1.5)
        for env_var in ("APPDATA", "LOCALAPPDATA"):
            base = Path(os.environ.get(env_var, ""))
            if base.exists():
                for sub in ("org.infinitesystems.sovereign-suite", "sovereign-suite-desktop", "SovereignSuite", "org.infinitesystems.sovereignsuite"):
                    d = base / sub
                    if d.exists():
                        for sf in d.rglob("desktop-setup.json"):
                            sf.unlink(missing_ok=True)

        subprocess.Popen([str(exe_path)])
        win3 = find_app_window(timeout=45)
        time.sleep(2.0)
        bring_app_front(win3)

        click_any(win3, "Start setup", exact=True, timeout=15)
        time.sleep(0.8)
        cb3 = find_ctrl(win3, control_types=("CheckBoxControl",), timeout=10)
        click_ctrl(cb3)
        time.sleep(0.4)
        click_any(win3, "I accept", exact=True, timeout=10)
        time.sleep(0.8)

        # Choose "Join existing firm"
        click_any(win3, "Join existing firm", exact=True, timeout=10)
        time.sleep(1.0)
        shot("j1-05-join-firm-folder.png")

        join_folder_edit = find_ctrl(win3, control_types=("EditControl",), timeout=10)
        set_edit(join_folder_edit, str(DATA_DIR), use_keys=True)
        time.sleep(0.4)
        # Click continue / use folder button
        for lbl in ("Use this folder", "Continue", "Next", "Find firm"):
            try:
                click_any(win3, lbl, exact=False, timeout=3)
                break
            except Exception:
                pass
        time.sleep(1.5)
        seat_txt = collect_visible_text(win3, 15000)
        shot("j1-06-join-firm-seat.png")

        # Claim a seat with fictional staff name
        try:
            seat_edit = find_ctrl(win3, control_types=("EditControl",), timeout=6)
            set_edit(seat_edit, "Marcus Fontenot, Staff", use_keys=True)
            time.sleep(0.4)
            for lbl in ("Join firm", "Claim seat", "Finish setup", "Continue"):
                try:
                    click_any(win3, lbl, exact=False, timeout=3)
                    break
                except Exception:
                    pass
            time.sleep(2.0)
        except Exception as e:
            print(f"[Join seat] {e}", flush=True)

        joined_txt = collect_visible_text(win3, 15000)
        shot("j1-07-join-firm-complete.png")
        firm_json = DATA_DIR / "firm.json"
        firm_raw = firm_json.read_text(encoding="utf-8") if firm_json.exists() else ""
        join_ok = ("Desktop 0.2.14" in joined_txt) and ("Suite home" in joined_txt or "Sovereign Accounting" in joined_txt) and ("Marcus Fontenot" in joined_txt or "Marcus Fontenot" in firm_raw or "Morgan Thibodeaux" in joined_txt)
        record(
            "REQ-12",
            "multi_pc_join_existing_firm_flow",
            join_ok,
            f"2nd PC joined existing DATA_DIR={join_ok}, firm.json_len={len(firm_raw)}, seat_screen_had_join={('seat' in seat_txt.lower() or 'firm' in seat_txt.lower())}",
            "j1-07-join-firm-complete.png",
        )
    finally:
        v1.stop()

    save_summary()
    if any(not c["ok"] for c in summary["checks"]):
        sys.exit(1)


if __name__ == "__main__":
    try:
        main()
    except Exception as _e:
        import traceback
        traceback.print_exc()
        record("FATAL", "unhandled_exception", False, str(_e))
        save_summary()
        sys.exit(1)
