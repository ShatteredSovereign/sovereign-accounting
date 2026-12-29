#!/usr/bin/env python3
"""
Drive the installed Sovereign Suite window through the real Check for Updates button.

Used by installed-exe-e2e.yml for the 0.2.10 -> 0.2.11 update path:
  --expect-version 0.2.10 --expect-offer 0.2.11   before the update (records what the live manifest offers)
  --expect-version 0.2.11                          after the update (app must reopen the same firm)

The Data Folder hash comparison is done by the workflow around this script, so this
script never writes into the Data Folder itself.
"""
import argparse
import json
import os
import subprocess
import sys
import time
from pathlib import Path

for _stream in (sys.stdout, sys.stderr):
    if hasattr(_stream, "reconfigure"):
        _stream.reconfigure(encoding="utf-8", errors="backslashreplace")

import uiautomation as auto
from PIL import ImageGrab

auto.SetGlobalSearchTimeout(10)


def collect_all_text(ctrl, max_depth=16):
    parts = []

    def walk(c, d):
        if d > max_depth:
            return
        try:
            name = c.Name
            if name:
                parts.append(name)
            for child in c.GetChildren():
                walk(child, d + 1)
        except Exception:  # noqa: BLE001 - UIA nodes can vanish mid-walk; record what was read.
            return

    walk(ctrl, 0)
    return "\n".join(parts)


def find_button(root, label, timeout=10):
    deadline = time.time() + timeout
    while time.time() < deadline:
        btn = root.ButtonControl(searchDepth=40, SubName=label)
        if btn.Exists(0.5):
            return btn
        time.sleep(0.4)
    return None


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--exe", required=True)
    parser.add_argument("--expect-version", required=True)
    parser.add_argument("--expect-offer", default="")
    parser.add_argument("--label", required=True)
    parser.add_argument("--out", required=True)
    args = parser.parse_args()

    out = Path(args.out)
    out.mkdir(parents=True, exist_ok=True)
    result = {"label": args.label, "exe": args.exe, "expectVersion": args.expect_version, "checks": {}}

    proc = subprocess.Popen([args.exe])
    win = None
    try:
        for _ in range(60):
            win = auto.WindowControl(searchDepth=1, SubName="Sovereign Suite")
            if win.Exists(0.5):
                break
            time.sleep(0.5)
        if not win or not win.Exists(1):
            raise RuntimeError("Sovereign Suite window did not appear")
        win.SetActive()
        time.sleep(2.5)
        before_txt = collect_all_text(win)
        ImageGrab.grab().save(out / f"{args.label}-01-opened.png")
        result["openedText"] = before_txt[:4000]
        result["checks"]["opens_without_reonboarding"] = "Start setup" not in before_txt
        result["checks"]["shows_expected_version"] = args.expect_version in before_txt

        btn = find_button(win, "Check for Updates", timeout=15)
        if btn is None:
            raise RuntimeError("Check for Updates button not found")
        btn.Click(simulateMove=True)
        time.sleep(5.0)
        upd_txt = collect_all_text(win)
        ImageGrab.grab().save(out / f"{args.label}-02-check-for-updates.png")
        result["updateText"] = upd_txt[:4000]
        low = upd_txt.lower()
        result["checks"]["update_check_reached_manifest"] = "could not check" not in low
        offered = bool(args.expect_offer) and (
            f"Version {args.expect_offer} is ready" in upd_txt
            or f"Download Sovereign-Suite-Setup-{args.expect_offer}.exe" in upd_txt
        )
        result["offeredExpectedUpdate"] = offered
        result["alreadyNewest"] = "newest published version" in low
        if args.expect_offer:
            # Recorded, not enforced: before the site manifest is promoted the live
            # manifest still names the older release, so the offer cannot appear yet.
            result["checks"]["update_offer_recorded"] = True
        else:
            result["checks"]["no_update_error"] = "could not" not in low
    except Exception as exc:  # noqa: BLE001 - fail closed and record the reason.
        result["error"] = str(exc)
    finally:
        try:
            if win is not None and win.Exists(0.5):
                win.GetWindowPattern().Close()
                time.sleep(3)
        except Exception:  # noqa: BLE001 - fall through to taskkill.
            pass
        subprocess.run(["taskkill", "/F", "/IM", "sovereign-suite-desktop.exe"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        subprocess.run(["taskkill", "/F", "/IM", "node.exe"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        try:
            proc.wait(timeout=10)
        except Exception:  # noqa: BLE001
            pass
        time.sleep(2)

    failed = [k for k, v in result["checks"].items() if not v]
    result["ok"] = not failed and "error" not in result
    (out / f"{args.label}.json").write_text(json.dumps(result, indent=2), encoding="utf-8")
    print(json.dumps(result, indent=2), flush=True)
    return 0 if result["ok"] else 1


if __name__ == "__main__":
    sys.exit(main())
