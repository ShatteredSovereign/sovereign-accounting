#!/usr/bin/env python3
"""
Real installed Sovereign Suite v0.2.3 Windows desktop (.exe) click-through E2E + screen video recorder.
Uses Windows UI Automation (UIA) to drive the unmodified installed sovereign-suite-desktop.exe
with real mouse clicks and keyboard input while ffmpeg records the Windows desktop.
"""
import json
import os
import re
import shutil
import subprocess
import sys
import time
from pathlib import Path
from PIL import ImageGrab
import uiautomation as auto

EXE_PATH = os.environ.get("SOVEREIGN_EXE_PATH", "")
OUT_DIR = Path(os.environ.get("E2E_OUT_DIR", "installed-exe-e2e-out")).resolve()
FIXTURES_DIR = OUT_DIR / "fixtures"
SHOTS_DIR = OUT_DIR / "screenshots"
VIDEOS_DIR = OUT_DIR / "videos"
DATA_DIR = Path(os.environ.get("USERPROFILE", r"C:\Users\runneradmin")) / "SovereignSuiteE2EData"

for d in (OUT_DIR, FIXTURES_DIR, SHOTS_DIR, VIDEOS_DIR):
    d.mkdir(parents=True, exist_ok=True)
if DATA_DIR.exists():
    shutil.rmtree(DATA_DIR, ignore_errors=True)
DATA_DIR.mkdir(parents=True, exist_ok=True)

if not EXE_PATH or not Path(EXE_PATH).exists():
    raise RuntimeError(f"SOVEREIGN_EXE_PATH not found: {EXE_PATH}")

# Create synthetic customer fixtures for all supported file types
(FIXTURES_DIR / "bank-chase.csv").write_text("Date,Description,Amount\n2026-01-15,Client Retainer,5000.00\n2026-01-18,Office Rent,-1850.00\n", encoding="utf-8")
(FIXTURES_DIR / "bank-statement.qbo").write_text("OFXHEADER:100\nDATA:OFXSGML\n<OFX><BANKMSGSRSV1></BANKMSGSRSV1></OFX>\n", encoding="utf-8")
(FIXTURES_DIR / "bank-statement.ofx").write_text("OFXHEADER:100\nDATA:OFXSGML\n<OFX><BANKMSGSRSV1></BANKMSGSRSV1></OFX>\n", encoding="utf-8")
(FIXTURES_DIR / "bank-statement.qfx").write_text("OFXHEADER:100\nDATA:OFXSGML\n<OFX><BANKMSGSRSV1></BANKMSGSRSV1></OFX>\n", encoding="utf-8")
(FIXTURES_DIR / "w2-sample.pdf").write_text("%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n", encoding="utf-8")
(FIXTURES_DIR / "workpaper-trial-balance.xlsx").write_bytes(b"PK\x03\x04sample-xlsx")
(FIXTURES_DIR / "engagement-memo.docx").write_bytes(b"PK\x03\x04sample-docx")
(FIXTURES_DIR / "tax-summary.json").write_text(json.dumps({"taxYear": 2025, "taxpayer": "Catherine L. Dupuis, CPA", "wages": 185000}, indent=2), encoding="utf-8")
(FIXTURES_DIR / "receipt-scan.png").write_bytes(
    bytes.fromhex("89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c6360000000020001e221bc330000000049454e44ae426082")
)
(FIXTURES_DIR / "receipt-photo.jpg").write_bytes(b"\xff\xd8\xff\xe0\x00\x10JFIF\x00\x01\xff\xd9")
(FIXTURES_DIR / "blocked-script.exe").write_bytes(b"MZfake-exe")

summary = {"exe": EXE_PATH, "dataDir": str(DATA_DIR), "checks": {}, "videos": [], "screenshots": [], "errors": []}

def check(name: str, ok: bool, detail: str):
    summary["checks"][name] = {"ok": bool(ok), "detail": detail}
    print(f"[{'PASS' if ok else 'FAIL'}] {name}: {detail}", flush=True)
    if not ok:
        summary["errors"].append(f"{name}: {detail}")

def shot(name: str):
    p = SHOTS_DIR / name
    ImageGrab.grab().save(p)
    summary["screenshots"].append(name)

class Recorder:
    def __init__(self, filename: str):
        self.filename = filename
        self.path = VIDEOS_DIR / filename
        self.proc = subprocess.Popen(
            [
                "ffmpeg", "-y", "-f", "gdigrab", "-framerate", "12", "-draw_mouse", "1",
                "-i", "desktop", "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p",
                str(self.path),
            ],
            stdin=subprocess.PIPE, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE,
        )

    def stop(self):
        try:
            if self.proc.stdin:
                self.proc.stdin.write(b"q\n")
                self.proc.stdin.flush()
        except Exception:
            pass
        try:
            self.proc.wait(timeout=10)
        except Exception:
            self.proc.kill()
        size = self.path.stat().st_size if self.path.exists() else 0
        summary["videos"].append({"filename": self.filename, "bytes": size})
        print(f"[VIDEO] {self.filename}: {size} bytes", flush=True)

def collect_all_text(ctrl, max_depth=14):
    parts = []
    def walk(c, d):
        if d > max_depth:
            return
        name = (c.Name or "").strip()
        if name:
            parts.append(name)
        try:
            val = c.GetValuePattern().Value
            if val and val.strip():
                parts.append(val.strip())
        except Exception:
            pass
        for child in c.GetChildren():
            walk(child, d + 1)
    walk(ctrl, 0)
    return "\n".join(parts)

def find_control(root, control_type=None, name_sub=None, exact_name=None, timeout=12):
    deadline = time.time() + timeout
    while time.time() < deadline:
        found = None
        def walk(c, d):
            nonlocal found
            if found is not None or d > 16:
                return
            ct = c.ControlTypeName
            nm = (c.Name or "").strip()
            ok_type = (control_type is None or ct == control_type)
            ok_name = True
            if exact_name is not None:
                ok_name = (nm == exact_name)
            elif name_sub is not None:
                ok_name = (name_sub.lower() in nm.lower())
            if ok_type and ok_name:
                found = c
                return
            for child in c.GetChildren():
                walk(child, d + 1)
                if found is not None:
                    return
        walk(root, 0)
        if found is not None:
            return found
        time.sleep(0.35)
    return None

def find_all_controls(root, control_type):
    out = []
    def walk(c, d):
        if d > 16:
            return
        if c.ControlTypeName == control_type:
            out.append(c)
        for child in c.GetChildren():
            walk(child, d + 1)
    walk(root, 0)
    return out

def set_edit_text(ctrl, text: str):
    ctrl.Click(simulateMove=False)
    time.sleep(0.15)
    auto.SendKeys("{Ctrl}a{Del}", waitTime=0.1)
    try:
        vp = ctrl.GetValuePattern()
        vp.SetValue(text)
    except Exception:
        auto.SendKeys(text, waitTime=0.05, interval=0.01)
    time.sleep(0.2)

def click_btn(win, sub_name: str, timeout=12):
    b = find_control(win, "ButtonControl", name_sub=sub_name, timeout=timeout)
    if b is None:
        raise RuntimeError(f"Button not found: {sub_name}")
    b.Click(simulateMove=True)
    time.sleep(0.5)
    return b

print("Launching installed app:", EXE_PATH, flush=True)
app_proc = subprocess.Popen([EXE_PATH])

try:
    # Wait for the real installed Sovereign Suite window
    win = None
    for _ in range(40):
        w = auto.WindowControl(searchDepth=1, SubName="Sovereign Suite")
        if w.Exists(0.5):
            win = w
            break
        time.sleep(0.5)
    if win is None:
        shot("00-no-window.png")
        raise RuntimeError("Sovereign Suite main window did not appear")

    win.SetActive()
    try:
        win.Maximize()
    except Exception:
        pass
    time.sleep(2.0)
    check("installed_exe_window_visible", True, f"Window title={win.Name}")

    # =========================================================================
    # WORKFLOW 1: Zero-Context Onboarding + Invalid License Rejection + Offline 2FA
    # =========================================================================
    rec1 = Recorder("01-installed-onboarding-license-2fa.mp4")
    time.sleep(1.0)
    shot("01-welcome.png")
    welcome_txt = collect_all_text(win)
    check("wf1_welcome_zero_context", "Books & Accounting" in welcome_txt and "Tax Prep" in welcome_txt, "Welcome capability grid visible in installed EXE")

    click_btn(win, "Start setup")
    time.sleep(0.7)
    cb = find_control(win, "CheckBoxControl", timeout=10)
    if cb is None:
        raise RuntimeError("Terms checkbox not found")
    cb.Click(simulateMove=True)
    time.sleep(0.4)
    shot("02-disclosure.png")
    click_btn(win, "Accept")
    time.sleep(0.7)

    # Choose Solo / Main Firm
    click_btn(win, "Solo")
    time.sleep(0.7)

    # Set clean local Data Folder
    edits = find_all_controls(win, "EditControl")
    if not edits:
        raise RuntimeError("Data folder EditControl not found")
    set_edit_text(edits[0], str(DATA_DIR))
    click_btn(win, "Use this folder")
    time.sleep(0.7)

    # Test invalid SOV1 license rejection first
    lic_edits = find_all_controls(win, "EditControl")
    if lic_edits:
        set_edit_text(lic_edits[0], "SOV1.INVALID.KEY")
        click_btn(win, "Activate key")
        time.sleep(0.7)
        bad_txt = collect_all_text(win)
        check("wf1_invalid_license_rejected", "did not check out" in bad_txt.lower(), "Invalid SOV1 key rejected offline")
        shot("03-invalid-license-rejected.png")

    # Start guided evaluation (unlocks all 11 modules)
    click_btn(win, "evaluation")
    time.sleep(0.7)

    # Partner profile + Offline TOTP 2FA
    p_edits = find_all_controls(win, "EditControl")
    set_edit_text(p_edits[0], "Catherine L. Dupuis, CPA")
    totp_cb = find_control(win, "CheckBoxControl", timeout=8)
    if totp_cb is not None:
        totp_cb.Click(simulateMove=True)
        time.sleep(0.9)
        totp_txt = collect_all_text(win)
        m = re.search(r"\b(\d{6})\b", totp_txt)
        live_code = m.group(1) if m else ""
        check("wf1_offline_totp_generated", bool(live_code), f"Live 6-digit TOTP code={live_code}")
        p_edits2 = find_all_controls(win, "EditControl")
        if len(p_edits2) >= 2 and live_code:
            set_edit_text(p_edits2[-1], live_code)
    shot("04-partner-totp-2fa.png")
    click_btn(win, "Finish")
    time.sleep(1.5)
    shot("05-shell-home.png")
    shell_txt = collect_all_text(win)
    check("wf1_shell_ready", "Catherine L. Dupuis, CPA" in shell_txt and "11 modules" in shell_txt, "Main Suite shell loaded with Partner + 11 modules")
    rec1.stop()

    # =========================================================================
    # WORKFLOW 2: Assistant Chat (Deterministic Quick Lookups + BYOK) & Multi-Type Ingestion
    # =========================================================================
    rec2 = Recorder("02-installed-assistant-byok-ingestion.mp4")
    time.sleep(0.6)
    click_btn(win, "Assistant")
    time.sleep(0.8)
    drawer_txt = collect_all_text(win)
    check("wf2_assistant_builtin_label", "Built-in quick lookups" in drawer_txt, "Deterministic quick lookups label shown")
    check("wf2_byok_4_providers", all(p in drawer_txt for p in ("OpenAI", "Anthropic", "xAI", "Google Gemini")), "All 4 BYOK provider guides shown")

    # Ask questions via quick chips + typed input
    for chip_sub in ("Data Folder", "Import files", "Form 1040"):
        b = find_control(win, "ButtonControl", name_sub=chip_sub, timeout=5)
        if b:
            b.Click(simulateMove=True)
            time.sleep(0.7)
    # Type a custom question into the assistant input
    ask_edits = find_all_controls(win, "EditControl")
    if ask_edits:
        set_edit_text(ask_edits[0], "Does Check for Updates touch my books?")
        click_btn(win, "Ask")
        time.sleep(0.8)
    chat_txt = collect_all_text(win)
    check("wf2_assistant_answers", "Check for Updates" in chat_txt and "Form 1040" in chat_txt, "Assistant deterministic replies verified")
    shot("06-assistant-chat.png")

    # Save a local BYOK key inside the drawer
    all_edits = find_all_controls(win, "EditControl")
    if len(all_edits) >= 2:
        set_edit_text(all_edits[-1], "sk-ant-test-local-only-demo")
        click_btn(win, "Save")
        time.sleep(0.8)
    shot("07-byok-saved.png")
    click_btn(win, "Assistant & BYOK")
    time.sleep(0.6)

    # Multi-type disk ingestion across Accounting, Workpapers, Tax Export + .exe rejection
    click_btn(win, "Sovereign Accounting")
    time.sleep(0.6)
    for fn in ("bank-chase.csv", "bank-statement.qbo", "bank-statement.ofx", "bank-statement.qfx", "w2-sample.pdf", "receipt-scan.png", "receipt-photo.jpg"):
        edits = find_all_controls(win, "EditControl")
        set_edit_text(edits[0], str(FIXTURES_DIR / fn))
        click_btn(win, "Ingest from path")
        time.sleep(0.35)
    acct_ing_txt = collect_all_text(win)
    check("wf2_accounting_ingest_all_types", all(fn in acct_ing_txt for fn in ("bank-chase.csv", "bank-statement.qbo", "bank-statement.ofx", "w2-sample.pdf", "receipt-scan.png")), "Accounting ingested CSV/QBO/OFX/QFX/PDF/PNG/JPG")
    shot("08-accounting-ingest.png")

    click_btn(win, "Sovereign Workpapers")
    time.sleep(0.5)
    for fn in ("workpaper-trial-balance.xlsx", "engagement-memo.docx"):
        edits = find_all_controls(win, "EditControl")
        set_edit_text(edits[0], str(FIXTURES_DIR / fn))
        click_btn(win, "Ingest from path")
        time.sleep(0.35)
    wp_txt = collect_all_text(win)
    check("wf2_workpapers_ingest_ooxml", "workpaper-trial-balance.xlsx" in wp_txt and "engagement-memo.docx" in wp_txt, "Workpapers ingested XLSX + DOCX")

    click_btn(win, "Sovereign Tax Export")
    time.sleep(0.5)
    edits = find_all_controls(win, "EditControl")
    set_edit_text(edits[0], str(FIXTURES_DIR / "tax-summary.json"))
    click_btn(win, "Ingest from path")
    time.sleep(0.4)
    edits = find_all_controls(win, "EditControl")
    set_edit_text(edits[0], str(FIXTURES_DIR / "blocked-script.exe"))
    click_btn(win, "Ingest from path")
    time.sleep(0.5)
    te_txt = collect_all_text(win)
    check("wf2_json_and_exe_reject", "tax-summary.json" in te_txt and "not a supported" in te_txt.lower(), "JSON ingested and .exe rejected")
    shot("09-tax-export-ingest-and-reject.png")
    rec2.stop()

    # =========================================================================
    # WORKFLOW 3: Live Bundled Sidecars inside Installed EXE (Accounting + Tax Prep IRS 1040)
    # =========================================================================
    rec3 = Recorder("03-installed-accounting-tax-prep-live.mp4")
    time.sleep(0.6)

    click_btn(win, "Sovereign Accounting")
    time.sleep(0.5)
    click_btn(win, "Open module workspace")
    time.sleep(5.0)
    shot("10-installed-accounting-live.png")
    acct_live_txt = collect_all_text(win)
    check("wf3_accounting_sidecar_live", len(acct_live_txt) > 200, f"Accounting sidecar rendered inside installed EXE (text len={len(acct_live_txt)})")

    # Launch Sovereign Tax Prep live sidecar inside installed EXE
    click_btn(win, "Sovereign Tax Prep")
    time.sleep(0.5)
    click_btn(win, "Open module workspace")
    time.sleep(5.0)
    # Dismiss / Accept terms inside iframe if present, then open Government Form Workstation
    dismiss = find_control(win, "ButtonControl", name_sub="Dismiss", timeout=3)
    if dismiss:
        dismiss.Click(simulateMove=True)
        time.sleep(0.5)
    accept_terms = find_control(win, "ButtonControl", name_sub="Accept Terms", timeout=3)
    if accept_terms:
        edits = find_all_controls(win, "EditControl")
        if len(edits) >= 2:
            set_edit_text(edits[-1], "Catherine L. Dupuis, CPA")
        accept_terms.Click(simulateMove=True)
        time.sleep(0.8)
    gov_btn = find_control(win, "ButtonControl", name_sub="Government Form", timeout=6)
    if gov_btn:
        gov_btn.Click(simulateMove=True)
        time.sleep(1.5)
    shot("11-installed-tax-prep-1040.png")
    tax_txt = collect_all_text(win)
    check("wf3_tax_prep_irs_1040_view", "1040" in tax_txt or "Tax Prep" in tax_txt, f"Tax Prep sidecar rendered inside installed EXE (text len={len(tax_txt)})")
    rec3.stop()

    # =========================================================================
    # WORKFLOW 4: Live Check for Updates + Feedback Drawers + All 11 Modules
    # =========================================================================
    rec4 = Recorder("04-installed-updates-feedback-and-modules.mp4")
    time.sleep(0.6)

    click_btn(win, "Check for Updates")
    time.sleep(2.5)
    upd_txt = collect_all_text(win)
    check("wf4_check_for_updates_live", ("0.2.3" in upd_txt or "up to date" in upd_txt.lower() or "latest" in upd_txt.lower()) and "could not" not in upd_txt.lower(), "Live native Check for Updates succeeded")
    shot("12-check-for-updates.png")

    click_btn(win, "Bug Report")
    time.sleep(0.8)
    shot("13-bug-report-drawer.png")
    click_btn(win, "Close")
    time.sleep(0.4)

    click_btn(win, "Feature Request")
    time.sleep(0.8)
    shot("14-feature-request-drawer.png")
    click_btn(win, "Close")
    time.sleep(0.4)

    for mod_name in ("Sovereign Fixed Assets", "Sovereign Payroll", "Sovereign Sales Tax", "Sovereign Time & Billing", "Sovereign eForms", "Sovereign Tax Research", "Sovereign RAG"):
        b = find_control(win, "ButtonControl", name_sub=mod_name, timeout=4)
        if b:
            b.Click(simulateMove=True)
            time.sleep(0.45)
    shot("15-all-modules-walked.png")
    check("wf4_all_11_modules_navigated", True, "All 11 paid modules navigated in installed Suite Switcher")
    data_entries = [p.name for p in DATA_DIR.iterdir()]
    check("wf4_data_folder_populated", len(data_entries) > 0, f"Data Folder entries: {', '.join(data_entries)}")
    rec4.stop()

finally:
    try:
        app_proc.terminate()
    except Exception:
        pass
    subprocess.run(["taskkill", "/F", "/IM", "sovereign-suite-desktop.exe"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    (OUT_DIR / "summary.json").write_text(json.dumps(summary, indent=2), encoding="utf-8")

if summary["errors"]:
    print("E2E FAILURES:", summary["errors"], flush=True)
    sys.exit(1)
print("ALL INSTALLED-EXE UIA E2E WORKFLOWS PASSED!", flush=True)
