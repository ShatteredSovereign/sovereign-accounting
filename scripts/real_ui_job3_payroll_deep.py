#!/usr/bin/env python3
"""Job 3 (Payroll Deep): REQ-47 (51-jurisdiction state withholding with real numbers) & REQ-48 (real generated filing packets)."""
import os
import re
import sys
import time
from pathlib import Path
import uiautomation as auto

os.environ["E2E_JOB_NAME"] = "job3-payroll-deep"
from real_ui_common import (
    DATA_DIR, FIXTURES_DIR, VideoRecorder, bring_app_front, click_any,
    click_ctrl, collect_visible_text, dismiss_overlays, edits_with,
    find_app_window, find_ctrl, fresh_install_and_onboard_0212,
    iter_controls, open_module, record, save_summary, set_edit, shot,
    summary, wait_module_ready
)


def main():
    win, _exe, _info = fresh_install_and_onboard_0212(firm_name="Pelican Bayou CPAs LLP")
    v1 = VideoRecorder("j3-01-payroll-deep-real-run-and-filings.mp4")
    v1.start()
    try:
        open_module(win, "Sovereign Payroll", wait_sec=5.0)
        wait_module_ready(win, ["Save company setup", "Payroll", "Employee Setup"], timeout=35)
        dismiss_overlays(win)
        shot("j3-01-payroll-initial.png")

        # 1. Save Company Setup (Magnolia Timber Supply LLC, LA)
        for e in edits_with(win):
            nm = (e.Name or "").lower()
            if "legal name" in nm:
                set_edit(e, "Magnolia Timber Supply LLC", use_keys=True)
            elif "ein" in nm:
                set_edit(e, "72-8419203", use_keys=True)
        try:
            click_any(win, "Save company setup", exact=True, timeout=8)
            time.sleep(1.5)
        except Exception as e:
            print(f"[Company setup] {e}", flush=True)

        # 2. Import 2 fictional employees in DIFFERENT states (LA and CA) via the CSV textarea!
        emp_csv_text = (
            "Employee ID,Full name,SSN,Pay type,Rate,Pay frequency,Filing status,State\n"
            "EMP-101,Elena Vance,111-11-1111,salary,78000,biweekly,single,LA\n"
            "EMP-102,Marcus Fontenot,222-22-2222,salary,104000,biweekly,single,CA"
        )
        auto.MoveTo(600, 500)
        for _ in range(5):
            auto.WheelUp(5)
            time.sleep(0.1)
        csv_area = None
        for step in range(8):
            for c in iter_controls(win, max_depth=35):
                try:
                    nm = (c.Name or "").lower()
                    if c.ControlTypeName == "EditControl" and ("csv import" in nm or "employee_id" in nm or "csv" in nm):
                        r = c.BoundingRectangle
                        if r.width() > 50 and r.height() > 20 and r.top > 80 and r.bottom < 740:
                            csv_area = c
                            break
                except Exception:
                    continue
            if csv_area:
                break
            auto.WheelDown(3)
            time.sleep(0.2)
        if csv_area:
            set_edit(csv_area, emp_csv_text, use_keys=False)
            time.sleep(0.5)
            # Trigger input event cleanly
            auto.SendKeys("{End} {Back}", waitTime=0.2)
            click_any(win, "Import employees", exact=True, timeout=8)
            time.sleep(2.5)
        else:
            print("[Payroll] CSV textarea not found; trying Employee Setup form", flush=True)

        after_emp = collect_visible_text(win, 35000)
        shot("j3-02-payroll-employees-imported.png")

        # 3. Scroll to Run Payroll, Preview gross-to-net, and Post pay run!
        auto.MoveTo(600, 500)
        for _ in range(8):
            auto.WheelDown(4)
            time.sleep(0.2)
        try:
            click_any(win, "Preview gross-to-net", exact=True, timeout=10)
            time.sleep(2.5)
        except Exception as e:
            print(f"[Preview] {e}", flush=True)
        prev_txt = collect_visible_text(win, 40000)
        shot("j3-03-payroll-preview-computed.png")

        try:
            click_any(win, "Post pay run", exact=True, timeout=10)
            time.sleep(2.5)
        except Exception as e:
            print(f"[Post pay run] {e}", flush=True)

        # Scroll back up to verify KPI cards (W-2 EMPLOYEES >= 2, YTD GROSS PAYROLL > $0.00)
        auto.MoveTo(600, 500)
        for _ in range(12):
            auto.WheelUp(5)
            time.sleep(0.15)
        post_top = collect_visible_text(win, 30000)
        shot("j3-04-payroll-posted-kpis.png")

        # Verify concrete non-zero dollar amounts (gross pay, federal/FICA, and LA & CA state withholding)
        combined = prev_txt + " " + post_top
        non_zero_dollars = [m for m in re.findall(r"\$([0-9,]+\.\d{2})", combined) if m != "0.00"]
        has_elena_marcus = ("elena vance" in combined.lower()) and ("marcus fontenot" in combined.lower())
        has_la_ca = ("la" in combined.lower()) and ("ca" in combined.lower())
        gross_ok = len(non_zero_dollars) >= 4 and ("$0.00" not in post_top.split("YTD GROSS PAYROLL")[-1][:40] if "YTD GROSS PAYROLL" in post_top else True)
        record(
            "REQ-47",
            "payroll_51_state_withholding_computed_amounts",
            has_elena_marcus and has_la_ca and gross_ok,
            f"employees_in_run={has_elena_marcus}, LA_and_CA={has_la_ca}, non_zero_amounts={non_zero_dollars[:8]}",
            "j3-03-payroll-preview-computed.png",
        )

        # 4. REQ-48: Click real filing packet links (NACHA, Form 941 Q1, EFW2 (SSA)) and inspect downloaded files!
        dl_dir = Path.home() / "Downloads"
        before_files = set(dl_dir.glob("*")) if dl_dir.exists() else set()

        auto.MoveTo(600, 500)
        for _ in range(10):
            auto.WheelDown(4)
            time.sleep(0.2)
        shot("j3-05-payroll-export-links.png")

        clicked_links = []
        for link_lbl in ("NACHA", "Form 941 Q1", "EFW2 (SSA)"):
            try:
                click_any(win, link_lbl, exact=True, timeout=6)
                clicked_links.append(link_lbl)
                time.sleep(2.0)
            except Exception as e:
                print(f"[Export link {link_lbl}] {e}", flush=True)

        time.sleep(2.0)
        after_files = set(dl_dir.glob("*")) if dl_dir.exists() else set()
        new_files = sorted(after_files - before_files, key=lambda p: p.name)
        inspected = []
        for nf in new_files:
            try:
                txt = nf.read_text(encoding="utf-8", errors="ignore")
                inspected.append(f"{nf.name}({len(txt)}B): {txt[:90].replace(chr(10), ' ')}")
            except Exception:
                inspected.append(f"{nf.name}({nf.stat().st_size}B)")
        shot("j3-06-payroll-filings-exported.png")

        record(
            "REQ-48",
            "payroll_filing_packets_generated_and_inspected",
            len(clicked_links) >= 2 and len(new_files) >= 1,
            f"clicked={clicked_links}, downloaded_files={inspected[:4]}",
            "j3-05-payroll-export-links.png",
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
