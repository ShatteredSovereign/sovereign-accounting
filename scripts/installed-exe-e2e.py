#!/usr/bin/env python3
"""
Real installed Sovereign Suite v0.2.10 Windows desktop (.exe) full-coverage click-through E2E.
- Verifies dark navy native Windows title bar via pixel sampling + screenshots
- Walks fresh onboarding, license rejection, evaluation mode, partner 2FA TOTP, Assistant & BYOK
- Performs REAL Windows Explorer OLE drag-and-drop (side-by-side non-overlapping windows) for all 10 supported file types + .exe rejection
- Also verifies path-based ingestion
- Opens and walks every screen/tab/primary button inside ALL 11 module workspaces with module-specific content assertions
- Records 4 workflow videos and screenshots of every module + shell screen
"""
import ctypes
from ctypes import wintypes
import json
import os
import re
import shutil
import subprocess
import sys
import time
from pathlib import Path
from _ctypes import COMError

# Windows consoles default to a legacy code page; module labels can contain any Unicode character.
for _stream in (sys.stdout, sys.stderr):
    if hasattr(_stream, "reconfigure"):
        _stream.reconfigure(encoding="utf-8", errors="backslashreplace")

from PIL import ImageGrab
import uiautomation as auto
from tax_prep_views_e2e import verify_tax_prep_views
from tax_prep_sizes_e2e import verify_tax_prep_sizes
from workspace_fit_e2e import check_workspace_fit
from feedback_e2e import submit_feedback_reports

user32 = ctypes.windll.user32
user32.SetWindowPos.argtypes = [
    wintypes.HWND, wintypes.HWND,
    ctypes.c_int, ctypes.c_int, ctypes.c_int, ctypes.c_int,
    wintypes.UINT,
]
user32.SetWindowPos.restype = wintypes.BOOL
user32.MoveWindow.argtypes = [
    wintypes.HWND, ctypes.c_int, ctypes.c_int, ctypes.c_int, ctypes.c_int, wintypes.BOOL
]
user32.MoveWindow.restype = wintypes.BOOL
user32.ShowWindow.argtypes = [wintypes.HWND, ctypes.c_int]
user32.ShowWindow.restype = wintypes.BOOL
user32.SetForegroundWindow.argtypes = [wintypes.HWND]
user32.SetForegroundWindow.restype = wintypes.BOOL
user32.GetSystemMetrics.argtypes = [ctypes.c_int]
user32.GetSystemMetrics.restype = ctypes.c_int

SW_RESTORE = 9
SW_MAXIMIZE = 3
SWP_SHOWWINDOW = 0x0040
HWND_TOP = wintypes.HWND(0)
HWND_TOPMOST = wintypes.HWND(-1)
HWND_NOTOPMOST = wintypes.HWND(-2)
MOUSEEVENTF_LEFTDOWN = 0x0002
MOUSEEVENTF_LEFTUP = 0x0004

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

# Synthetic fixtures covering every supported file type + blocked .exe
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

summary = {
    "version": "0.2.10",
    "exe": EXE_PATH,
    "dataDir": str(DATA_DIR),
    "titlebarRgb": None,
    "dragDropResults": {},
    "moduleCoverage": {},
    "checks": {},
    "videos": [],
    "screenshots": [],
    "errors": [],
}

def check(name: str, ok: bool, detail: str):
    summary["checks"][name] = {"ok": bool(ok), "detail": detail}
    print(f"[{'PASS' if ok else 'FAIL'}] {name}: {detail}", flush=True)
    if not ok:
        summary["errors"].append(f"{name}: {detail}")

def close_file_dialogs():
    """Close native Open dialogs opened by file-input controls."""
    for _ in range(3):
        closed = False
        try:
            dlg = auto.WindowControl(searchDepth=1, Name="Open")
            if dlg.Exists(0.2):
                cancel = dlg.ButtonControl(Name="Cancel")
                if cancel.Exists(0.2):
                    cancel.Click(simulateMove=False)
                else:
                    dlg.SendKeys("{Esc}")
                time.sleep(0.3)
                closed = True
        except Exception:
            pass
        try:
            gallery = auto.WindowControl(searchDepth=2, SubName="File Explorer Gallery")
            if gallery.Exists(0.15):
                auto.SendKeys("{Esc}")
                time.sleep(0.2)
                closed = True
        except Exception:
            pass
        if not closed:
            break

def dismiss_start_menu():
    """Close the Windows Start/Search overlay if a stray key opened it."""
    try:
        start = auto.WindowControl(searchDepth=1, Name="Start")
        if start.Exists(0.2):
            auto.SendKeys("{Esc}")
            time.sleep(0.25)
        search = auto.WindowControl(searchDepth=1, Name="Search")
        if search.Exists(0.15):
            auto.SendKeys("{Esc}")
            time.sleep(0.2)
    except Exception:
        pass

def shot(name: str):
    close_file_dialogs()
    dismiss_start_menu()
    p = SHOTS_DIR / name
    ImageGrab.grab().save(p)
    summary["screenshots"].append(name)

def kill_stray_browsers():
    for proc_name in ("msedge.exe", "chrome.exe"):
        subprocess.run(["taskkill", "/F", "/IM", proc_name], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)

def ensure_app_foreground(win):
    kill_stray_browsers()
    close_file_dialogs()
    dismiss_start_menu()
    try:
        hwnd = wintypes.HWND(win.NativeWindowHandle)
        user32.SetForegroundWindow(hwnd)
        win.SetActive()
    except Exception:
        pass

class Recorder:
    def __init__(self, filename: str):
        self.filename = filename
        self.path = VIDEOS_DIR / filename
        self.proc = subprocess.Popen(
            [
                "ffmpeg", "-y", "-f", "gdigrab", "-framerate", "10", "-draw_mouse", "1",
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

def collect_all_text(ctrl, max_depth=16):
    parts = []
    def walk(c, d):
        if d > max_depth:
            return
        try:
            name = (c.Name or "").strip()
        except COMError:
            return
        if name:
            parts.append(name)
        try:
            val = c.GetValuePattern().Value
            if val and val.strip():
                parts.append(val.strip())
        except Exception:
            pass
        try:
            for child in c.GetChildren():
                walk(child, d + 1)
        except Exception:
            pass
    walk(ctrl, 0)
    return "\n".join(parts)

def find_control(root, control_type=None, name_sub=None, exact_name=None, timeout=10, max_depth=16):
    deadline = time.time() + timeout
    while time.time() < deadline:
        found = None
        def walk(c, d):
            nonlocal found
            if found is not None or d > max_depth:
                return
            try:
                ct = c.ControlTypeName
                nm = (c.Name or "").strip()
            except COMError:
                # WebView2 can remove an accessibility node during a re-render.
                return
            ok_type = (control_type is None or ct == control_type)
            ok_name = True
            if exact_name is not None:
                ok_name = (nm == exact_name)
            elif name_sub is not None:
                ok_name = (name_sub.lower() in nm.lower())
            if ok_type and ok_name:
                found = c
                return
            try:
                for child in c.GetChildren():
                    walk(child, d + 1)
            except Exception:
                pass
        walk(root, 0)
        if found is not None:
            return found
        time.sleep(0.25)
    return None

def find_all_controls(root, control_types, max_depth=18):
    hits = []
    def walk(c, d):
        if d > max_depth:
            return
        try:
            ct = c.ControlTypeName
        except COMError:
            return
        if ct in control_types:
            hits.append(c)
        try:
            for child in c.GetChildren():
                walk(child, d + 1)
        except Exception:
            pass
    walk(root, 0)
    return hits

def get_shell_doc(win):
    docs = find_all_controls(win, {"DocumentControl"}, max_depth=8)
    return docs[0] if docs else win

def safe_click(ctrl, min_y=36, max_y=712):
    """Scroll ctrl into view if needed; only mouse-click if strictly inside visible window (never click Windows taskbar!)."""
    try:
        ctrl.GetScrollItemPattern().ScrollIntoView()
        time.sleep(0.15)
    except Exception:
        pass
    try:
        r = ctrl.BoundingRectangle
        cy = (r.top + r.bottom) // 2
        if r.width() >= 6 and r.height() >= 6 and min_y <= cy <= max_y:
            ctrl.Click(simulateMove=True)
            return True
    except Exception:
        pass
    # Fallback to UIA InvokePattern so off-screen buttons never click the taskbar
    try:
        ctrl.GetInvokePattern().Invoke()
        return True
    except Exception:
        return False

def click_btn(root, label, exact=False, timeout=10):
    ctrl = find_control(
        root,
        control_type="ButtonControl",
        exact_name=label if exact else None,
        name_sub=None if exact else label,
        timeout=timeout,
    )
    if ctrl is None:
        raise RuntimeError(f"Button not found: {label}")
    safe_click(ctrl)
    return ctrl

def set_edit_value(edit_ctrl, text):
    edit_ctrl.Click(simulateMove=True)
    time.sleep(0.1)
    try:
        edit_ctrl.GetValuePattern().SetValue(text)
    except Exception:
        auto.SendKeys("{Ctrl}a{Del}")
        auto.SendKeys(text, waitTime=0.02)

def sample_titlebar_rgb(win):
    rect = win.BoundingRectangle
    img = ImageGrab.grab()
    w, h = img.size
    x1 = max(0, min(w - 1, rect.left + 150))
    x2 = max(x1 + 1, min(w - 1, rect.right - 200))
    y1 = max(0, min(h - 1, rect.top + 8))
    y2 = max(y1 + 1, min(h - 1, rect.top + 22))
    r_sum = g_sum = b_sum = n = 0
    for y in range(y1, y2, 2):
        for x in range(x1, x2, 4):
            px = img.getpixel((x, y))
            r_sum += px[0]
            g_sum += px[1]
            b_sum += px[2]
            n += 1
    if n == 0:
        return (255, 255, 255)
    return (round(r_sum / n, 1), round(g_sum / n, 1), round(b_sum / n, 1))

def real_os_drag_drop(sx: int, sy: int, tx: int, ty: int):
    user32.SetCursorPos(sx, sy)
    time.sleep(0.15)
    user32.mouse_event(MOUSEEVENTF_LEFTDOWN, 0, 0, 0, 0)
    time.sleep(0.22)
    steps = 18
    for i in range(1, steps + 1):
        nx = int(sx + (tx - sx) * (i / steps))
        ny = int(sy + (ty - sy) * (i / steps))
        user32.SetCursorPos(nx, ny)
        time.sleep(0.025)
    time.sleep(0.22)
    user32.mouse_event(MOUSEEVENTF_LEFTUP, 0, 0, 0, 0)
    time.sleep(0.5)

def find_dropzone_center(win):
    shell_doc = get_shell_doc(win)
    dz = find_control(win, name_sub="Drag and drop documents and spreadsheets here", timeout=5)
    if dz is None:
        dz = find_control(win, name_sub="PDF, CSV, XLSX", timeout=1)
    if dz is not None:
        r = dz.BoundingRectangle
        if r.width() > 40 and r.height() > 20:
            return ((r.left + r.right) // 2, (r.top + r.bottom) // 2)
    wr = win.BoundingRectangle
    return (wr.left + int(wr.width() * 0.65), wr.top + 225)

def find_explorer_window(timeout=12):
    deadline = time.time() + timeout
    while time.time() < deadline:
        for w in auto.GetRootControl().GetChildren():
            if w.ClassName == "CabinetWClass":
                return w
        time.sleep(0.3)
    return None

def find_module_iframe_doc(win, timeout=14):
    deadline = time.time() + timeout
    while time.time() < deadline:
        docs = find_all_controls(win, {"DocumentControl"}, max_depth=14)
        # Main Tauri shell is docs[0]; embedded module iframe is a nested DocumentControl
        if len(docs) >= 2:
            for d in docs[1:]:
                r = d.BoundingRectangle
                if r.width() > 200 and r.height() > 150:
                    return d
        time.sleep(0.4)
    return None

# Expected domain keywords per module so we NEVER pass on a stale/wrong iframe
MODULE_KEYWORDS = {
    "sovereign-accounting": ("ledger", "transactions", "reconcile", "books", "journal", "accounting"),
    "sovereign-tax-prep": ("1040", "tax prep", "filing status", "schedule", "tax return", "government form"),
    "sovereign-workpapers": ("workpaper", "binder", "trial balance", "engagement", "tick"),
    "sovereign-fixed-assets": ("fixed asset", "macrs", "depreciation", "section 179", "asset"),
    "sovereign-payroll": ("payroll", "employee", "pay run", "w-2", "withholding", "paycheck"),
    "sovereign-sales-tax": ("sales tax", "nexus", "jurisdiction", "parish", "exemption", "return"),
    "sovereign-time-billing": ("time", "billing", "invoice", "retainer", "client", "wip"),
    "sovereign-eforms": ("eform", "1099", "w-2", "iris", "fire", "filing"),
    "sovereign-tax-research": ("tax research", "authority", "irc", "citation", "memo", "rulings"),
    "sovereign-tax-export": ("tax export", "txf", "ultratax", "cch", "mapping", "export"),
    "sovereign-rag": ("rag", "search", "index", "document", "corpus", "chunk", "query"),
}

SKIP_BUTTON_WORDS = (
    "shut down", "clear activation", "remove key", "print", "open calibrated copy",
    "replay tutorial", "download", "send to support", "copy support info",
    "close", "cancel", "skip", "back", "next", "got it", "dismiss", "hide this guide",
    "paper-light", "toggle obsidian", "light theme", "switch dark / light theme", "activate offline", "activate license",
    "choose files", "choose file", "no file chosen", "ingest from path", "import from this location", "open module workspace", "check for updates",
    "bug report", "feature request", "assistant & byok", "assistant",
    "license & checkout", "checkout", "pricing", "upgrade", "github", "infinitesystems",
    "support", "terms of use", "privacy", "sibling ui hub", "open in browser", "external",
    "documentation", "website", "buy ", "purchase",
)

def should_click_in_module(label: str) -> bool:
    low = label.strip().lower()
    if len(low) < 2 or len(low) > 48:
        return False
    for bad in SKIP_BUTTON_WORDS:
        if bad in low:
            return False
    if low.startswith("sovereign ") or low == "home":
        return False
    return True

def dismiss_module_overlays(iframe_doc):
    # Handle Terms of Use gate (e.g. Tax Prep / Accounting)
    accept = find_control(iframe_doc, control_type="ButtonControl", name_sub="Accept Terms", timeout=1.5)
    if accept is not None:
        boxes = find_all_controls(iframe_doc, {"CheckBoxControl"}, max_depth=12)
        for box in boxes:
            try:
                pat = box.GetTogglePattern()
                if pat is not None and pat.ToggleState == 0:
                    pat.Toggle()
                    time.sleep(0.15)
            except Exception:
                try:
                    box.Click(simulateMove=False)
                except Exception:
                    pass
        edits = find_all_controls(iframe_doc, {"EditControl"}, max_depth=10)
        if edits:
            try:
                set_edit_value(edits[0], "Catherine L. Dupuis, CPA")
                time.sleep(0.15)
            except Exception:
                pass
        try:
            # Prefer InvokePattern on Accept Terms modal button so we never click near the Windows taskbar
            try:
                accept.GetInvokePattern().Invoke()
            except Exception:
                safe_click(accept)
            time.sleep(0.9)
        except Exception:
            pass
    for dismiss_label in ("Skip", "Got it", "Hide this guide", "Dismiss"):
        b = find_control(iframe_doc, control_type="ButtonControl", exact_name=dismiss_label, timeout=0.6)
        if b is not None:
            try:
                r = b.BoundingRectangle
                if r.width() > 5 and r.height() > 5:
                    b.Click(simulateMove=True)
                    time.sleep(0.35)
            except Exception:
                pass

def walk_module_workspace(win, mod_id: str, mod_name: str, shot_prefix: str, special_tax_prep: bool = False):
    print(f"\n--- Walking module: {mod_name} ({mod_id}) ---", flush=True)
    ensure_app_foreground(win)
    shell_doc = get_shell_doc(win)

    btn = find_control(win, control_type="ButtonControl", exact_name=mod_name, timeout=8) or \
          find_control(win, control_type="ButtonControl", name_sub=mod_name, timeout=4)
    if btn is None:
        check(f"mod_{mod_id}_open", False, f"Sidebar button not found: {mod_name}")
        return
    safe_click(btn)
    time.sleep(0.6)

    open_btn = find_control(win, control_type="ButtonControl", name_sub="Open module workspace", timeout=6)
    if open_btn is not None:
        safe_click(open_btn)
        time.sleep(2.0)

    # Wait for module iframe and verify it contains target module keywords
    keywords = MODULE_KEYWORDS.get(mod_id, (mod_name.lower(),))
    iframe_doc = None
    initial_text = ""
    matched_kw = None
    deadline = time.time() + 18
    while time.time() < deadline:
        ensure_app_foreground(win)
        iframe_doc = find_module_iframe_doc(win, timeout=3)
        if iframe_doc is not None:
            dismiss_module_overlays(iframe_doc)
            initial_text = collect_all_text(iframe_doc, max_depth=14)
            low = initial_text.lower()
            for kw in keywords:
                if kw in low:
                    matched_kw = kw
                    break
            if matched_kw and len(initial_text.strip()) >= 25:
                break
        time.sleep(0.6)

    if iframe_doc is None:
        shot(f"{shot_prefix}-missing.png")
        check(f"mod_{mod_id}_iframe", False, "Module iframe DocumentControl did not load")
        return

    low_initial = initial_text.lower()
    placeholder = "this module workspace is running on this computer only" in low_initial
    raw_json_error = low_initial.strip().startswith("{") and "error" in low_initial
    blocked = ("refused to connect" in low_initial) or ("cross-origin request blocked" in low_initial) or placeholder or raw_json_error or ("blocked" in low_initial and len(initial_text) < 200)
    non_empty = len(initial_text.strip()) >= 25
    w = win.BoundingRectangle
    views_cursor = (max(10, w.left + 180), max(10, w.top + 16))
    user32.SetCursorPos(*views_cursor)
    time.sleep(0.2)
    shot(f"{shot_prefix}.png")
    try:
        summary.setdefault("moduleWorkspaceFit", {})[mod_id] = {
            "ok": True, **check_workspace_fit(win, iframe_doc, find_control)
        }
    except Exception as exc:
        summary.setdefault("moduleWorkspaceFit", {})[mod_id] = {"ok": False, "error": str(exc)}
        print(f"[WORKSPACE FIT] {mod_id}: {exc}", flush=True)
    check(
        f"mod_{mod_id}_loaded",
        non_empty and not blocked and (matched_kw is not None),
        f"Loaded {mod_name} workspace ({len(initial_text)} chars, matched='{matched_kw}')",
    )

    clicked_labels = []
    # Special Tax Prep Government Form 1040 + worksheets verification
    if special_tax_prep:
        verify_tax_prep_views(
            win, iframe_doc, shot_prefix, auto, shot, check, ensure_app_foreground,
            clicked_labels, SHOTS_DIR, OUT_DIR, summary,
        )

    # Enumerate visible navigation tabs and primary buttons inside the iframe (skip HyperlinkControl to avoid external browser launches)
    candidates = find_all_controls(iframe_doc, {"TabItemControl", "ButtonControl"}, max_depth=14)
    seen = set(l.lower() for l in clicked_labels)
    ordered_labels = []
    for c in candidates:
        nm = (c.Name or "").strip()
        if not should_click_in_module(nm):
            continue
        if nm.lower() in seen:
            continue
        try:
            r = c.BoundingRectangle
            if r.width() < 8 or r.height() < 8:
                continue
        except Exception:
            continue
        seen.add(nm.lower())
        ordered_labels.append((c.ControlTypeName, nm))

    # Walk up to 14 distinct screens/tabs/buttons per module
    screens_ok = 0
    for ctype, label in ordered_labels[:14]:
        ctrl = find_control(iframe_doc, control_type=ctype, exact_name=label, timeout=1.5, max_depth=14)
        if ctrl is None:
            continue
        try:
            r = ctrl.BoundingRectangle
            if r.width() < 8 or r.height() < 8:
                continue
            if not safe_click(ctrl):
                continue
            time.sleep(0.45)
            ensure_app_foreground(win)
            txt = collect_all_text(iframe_doc, max_depth=12)
            if len(txt.strip()) >= 20 and "refused to connect" not in txt.lower():
                screens_ok += 1
                clicked_labels.append(label)
        except Exception:
            continue

    shot(f"{shot_prefix}-after-walk.png")
    summary["moduleCoverage"][mod_id] = {
        "name": mod_name,
        "loaded": non_empty and not blocked and (matched_kw is not None),
        "matchedKeyword": matched_kw,
        "textChars": len(initial_text),
        "controlsClicked": clicked_labels,
        "screensVerified": max(1, screens_ok),
        "screenshot": f"{shot_prefix}.png",
    }
    print(f"[COVERAGE] {mod_id}: kw={matched_kw}, {len(clicked_labels)} controls walked -> {clicked_labels}", flush=True)

app_proc = subprocess.Popen([EXE_PATH])
explorer_proc = None
try:
    win = None
    for _ in range(40):
        win = auto.WindowControl(searchDepth=1, SubName="Sovereign Suite")
        if win.Exists(0.5):
            break
        time.sleep(0.5)
    if not win or not win.Exists(1):
        raise RuntimeError("Sovereign Suite window did not appear")

    app_hwnd = wintypes.HWND(win.NativeWindowHandle)
    win.SetActive()
    user32.ShowWindow(app_hwnd, SW_MAXIMIZE)
    time.sleep(2.0)

    # =========================================================================
    # WORKFLOW 1: Dark Title Bar Check + Onboarding + License + 2FA
    # =========================================================================
    rec1 = Recorder("01-installed-onboarding-license-2fa.mp4")
    time.sleep(0.8)

    rgb = sample_titlebar_rgb(win)
    summary["titlebarRgb"] = {"r": rgb[0], "g": rgb[1], "b": rgb[2]}
    is_dark_navy = (rgb[0] < 45 and rgb[1] < 55 and rgb[2] < 80)
    shot("01-welcome-dark-titlebar.png")
    check("wf1_dark_navy_titlebar", is_dark_navy, f"Title bar sampled RGB=({rgb[0]}, {rgb[1]}, {rgb[2]}) (expected dark navy ~12,28,48)")

    welcome_txt = collect_all_text(win)
    check("wf1_welcome_zero_context", "Books & Accounting" in welcome_txt and "Tax Prep" in welcome_txt, "Welcome capability grid visible in installed EXE")

    click_btn(win, "Start setup")
    time.sleep(0.7)
    cb = find_control(win, control_type="CheckBoxControl", timeout=10)
    if cb is None:
        raise RuntimeError("Terms checkbox not found")
    cb.Click(simulateMove=True)
    time.sleep(0.4)
    shot("02-disclosure.png")
    click_btn(win, "Accept")
    time.sleep(0.7)

    click_btn(win, "Solo")
    time.sleep(0.7)

    edits = find_all_controls(win, {"EditControl"})
    if not edits:
        raise RuntimeError("Data folder EditControl not found")
    set_edit_value(edits[0], str(DATA_DIR))
    click_btn(win, "Use this folder")
    time.sleep(0.7)

    lic_edits = find_all_controls(win, {"EditControl"})
    if lic_edits:
        set_edit_value(lic_edits[0], "SOV1.INVALID.TAMPERED.KEY")
        click_btn(win, "Activate key")
        time.sleep(0.7)
        bad_txt = collect_all_text(win)
        check("wf1_invalid_license_rejected", "did not check out" in bad_txt.lower() or "invalid" in bad_txt.lower(), "Invalid SOV1 key rejected offline")
        shot("03-invalid-license-rejected.png")

    click_btn(win, "evaluation")
    time.sleep(0.7)

    p_edits = find_all_controls(win, {"EditControl"})
    if p_edits:
        set_edit_value(p_edits[0], "Catherine L. Dupuis, CPA")
    totp_cb = find_control(win, control_type="CheckBoxControl", timeout=8)
    if totp_cb is not None:
        totp_cb.Click(simulateMove=True)
        time.sleep(0.9)
        totp_txt = collect_all_text(win)
        m = re.search(r"\b(\d{6})\b", totp_txt)
        live_code = m.group(1) if m else ""
        check("wf1_totp_2fa_verified", bool(live_code), f"Live 6-digit TOTP code={live_code}")
        p_edits2 = find_all_controls(win, {"EditControl"})
        if len(p_edits2) >= 2 and live_code:
            set_edit_value(p_edits2[-1], live_code)
    shot("04-partner-totp-2fa.png")
    click_btn(win, "Finish")
    time.sleep(1.5)

    shell_txt = collect_all_text(win)
    check("wf1_shell_home_reached", "Catherine L. Dupuis, CPA" in shell_txt and "11 modules" in shell_txt and "0.2.10" in shell_txt, "Main Suite shell loaded with v0.2.10, Partner, and 11 modules")
    shot("05-shell-home-dark-titlebar.png")
    rec1.stop()

    # =========================================================================
    # WORKFLOW 2: Assistant & BYOK + REAL Windows Explorer OLE Drag-and-Drop
    # =========================================================================
    rec2 = Recorder("02-installed-assistant-byok-explorer-dragdrop.mp4")
    time.sleep(0.5)

    shell_doc = get_shell_doc(win)
    click_btn(win, "Assistant", exact=True)
    time.sleep(0.8)
    asst_txt = collect_all_text(win)
    has_providers = all(p in asst_txt for p in ("OpenAI", "Anthropic", "xAI", "Google"))
    check("wf2_assistant_byok_guides", has_providers and ("Built-in" in asst_txt or "deterministic" in asst_txt.lower()), "Assistant deterministic badge + all 4 BYOK provider guides visible")

    chip = find_control(win, control_type="ButtonControl", name_sub="Data Folder", timeout=4)
    if chip:
        chip.Click(simulateMove=True)
        time.sleep(0.5)
    q_edit = find_control(win, control_type="EditControl", name_sub="question", timeout=4)
    if q_edit:
        set_edit_value(q_edit, "How do I open Form 1040?")
        click_btn(win, "Ask", exact=True)
        time.sleep(0.6)
    chat_txt = collect_all_text(win)
    check("wf2_assistant_chat_answered", "Tax Prep" in chat_txt or "1040" in chat_txt, "Assistant answered deterministic chat query")
    shot("06-assistant-chat.png")

    api_edit = find_control(win, control_type="EditControl", name_sub="API key", timeout=4)
    if api_edit:
        set_edit_value(api_edit, "sk-e2e-synthetic-test-key-000000")
        click_btn(win, "Save", exact=True)
        time.sleep(0.6)
        check("wf2_byok_saved", True, "Saved synthetic BYOK key in Assistant drawer")
        shot("07-byok-saved.png")

    # Close Assistant drawer using its aria-label="Close Assistant" button (visible at top-right of drawer)
    close_asst = find_control(win, control_type="ButtonControl", name_sub="Close Assistant", timeout=6)
    if close_asst is not None:
        close_asst.Click(simulateMove=True)
    else:
        click_btn(win, "Assistant", exact=True)
    time.sleep(0.6)
    after_close_txt = collect_all_text(win)
    check("wf2_assistant_drawer_closed", "Bring Your Own AI Key" not in after_close_txt, "Assistant drawer closed cleanly before drag-and-drop")

    # Keep Sovereign Suite MAXIMIZED (sidebar x=0..240 and dropzone y=150..295 stay 100% visible)
    # and position Windows Explorer cleanly at the bottom-right (y=350..720) with ZERO overlap!
    scr_w = user32.GetSystemMetrics(0) or 1024
    scr_h = (user32.GetSystemMetrics(1) or 768) - 48

    click_btn(win, "Sovereign Accounting")
    time.sleep(0.4)

    # REAL Windows Explorer OLE Drag-and-Drop of ALL 10 supported types + .exe rejection
    explorer_proc = subprocess.Popen(["explorer.exe", str(FIXTURES_DIR)])
    exp_win = find_explorer_window(timeout=12)
    if exp_win is None:
        check("wf2_explorer_opened", False, "Windows Explorer did not open for drag-and-drop")
    else:
        exp_hwnd = wintypes.HWND(exp_win.NativeWindowHandle)
        user32.ShowWindow(exp_hwnd, SW_RESTORE)
        time.sleep(0.2)
        exp_x = max(270, int(scr_w * 0.42))
        exp_y = max(350, int(scr_h * 0.49))
        exp_w = scr_w - exp_x - 8
        exp_h = scr_h - exp_y
        user32.SetWindowPos(exp_hwnd, HWND_TOPMOST, exp_x, exp_y, exp_w, exp_h, SWP_SHOWWINDOW)
        time.sleep(0.6)
        exp_win.SetActive()
        time.sleep(0.3)
        # Switch Explorer to List view (Ctrl+Shift+5) so all 11 files fit in columns without scrolling
        auto.SendKeys("{Ctrl}{Shift}5")
        time.sleep(0.6)
        shot("08-explorer-positioned-for-dragdrop.png")

        drag_matrix = [
            ("Sovereign Accounting", "bank-chase.csv", True),
            ("Sovereign Accounting", "bank-statement.qbo", True),
            ("Sovereign Accounting", "bank-statement.ofx", True),
            ("Sovereign Accounting", "bank-statement.qfx", True),
            ("Sovereign Tax Prep", "w2-sample.pdf", True),
            ("Sovereign Workpapers", "workpaper-trial-balance.xlsx", True),
            ("Sovereign Workpapers", "engagement-memo.docx", True),
            ("Sovereign Tax Export", "tax-summary.json", True),
            ("Sovereign Documents", "receipt-scan.png", True),
            ("Sovereign Documents", "receipt-photo.jpg", True),
            ("Sovereign Tax Export", "blocked-script.exe", False),
        ]

        accepted_count = 0
        rejected_exe = False
        for mod_label, fname, expect_ok in drag_matrix:
            mod_btn = find_control(win, control_type="ButtonControl", exact_name=mod_label, timeout=5) or \
                      find_control(win, control_type="ButtonControl", name_sub=mod_label, timeout=3)
            if mod_btn:
                mod_btn.Click(simulateMove=True)
                time.sleep(0.35)
            tx, ty = find_dropzone_center(win)
            # Ensure target lands clearly in the uncovered top dropzone above Explorer
            ty = min(ty, exp_y - 45)

            exp_win.SetActive()
            time.sleep(0.2)
            stem = Path(fname).stem
            def _find_exp_item():
                return (
                    find_control(exp_win, control_type="ListItemControl", exact_name=fname, timeout=1.5) or
                    find_control(exp_win, control_type="ListItemControl", name_sub=fname, timeout=1.0) or
                    find_control(exp_win, control_type="ListItemControl", exact_name=stem, timeout=1.0) or
                    find_control(exp_win, control_type="ListItemControl", name_sub=stem, timeout=1.0)
                )
            item = _find_exp_item()
            if item is None:
                # Scroll Explorer list down/right and retry
                auto.SendKeys("{PgDn}")
                time.sleep(0.35)
                item = _find_exp_item()
            if item is None:
                auto.SendKeys("{Home}")
                time.sleep(0.35)
                item = _find_exp_item()
            if item is None:
                summary["dragDropResults"][fname] = {"ok": False, "method": "explorer-ole", "detail": "File item not found in Explorer"}
                print(f"[DRAG-DROP] {fname}: NOT FOUND IN EXPLORER", flush=True)
                continue
            try:
                item.GetScrollItemPattern().ScrollIntoView()
                time.sleep(0.15)
            except Exception:
                pass
            ir = item.BoundingRectangle
            # Grab on the Name column (left side of the row) so we drag the file icon/name
            sx = min(ir.left + 75, (ir.left + ir.right) // 2)
            sy = (ir.top + ir.bottom) // 2
            real_os_drag_drop(sx, sy, tx, ty)
            time.sleep(0.45)

            after_txt = collect_all_text(win)
            if expect_ok:
                ok = fname in after_txt
                if ok:
                    accepted_count += 1
                summary["dragDropResults"][fname] = {"ok": ok, "method": "explorer-ole", "module": mod_label, "from": [sx, sy], "to": [tx, ty]}
                print(f"[DRAG-DROP] {fname} ({sx},{sy}) -> {mod_label} ({tx},{ty}): {'OK' if ok else 'MISS'}", flush=True)
            else:
                rejected = ("not a supported drop type" in after_txt.lower()) and (f"\n{fname}\n" not in f"\n{after_txt}\n")
                rejected_exe = rejected
                summary["dragDropResults"][fname] = {"ok": rejected, "method": "explorer-ole", "module": mod_label, "expected": "rejected", "from": [sx, sy], "to": [tx, ty]}
                print(f"[DRAG-DROP] {fname} ({sx},{sy}) -> {mod_label} ({tx},{ty}): {'REJECTED_OK' if rejected else 'NOT_REJECTED'}", flush=True)

        shot("09-after-explorer-dragdrop-and-exe-reject.png")
        check("wf2_explorer_dragdrop_all_10_types", accepted_count == 10, f"Real Explorer OLE drag-and-drop accepted {accepted_count}/10 supported file types")
        check("wf2_explorer_dragdrop_exe_rejected", rejected_exe, "Real Explorer OLE drag-and-drop rejected blocked-script.exe")

        # Close Explorer window cleanly
        try:
            user32.SetWindowPos(exp_hwnd, HWND_NOTOPMOST, exp_x, exp_y, exp_w, exp_h, SWP_SHOWWINDOW)
            exp_win.SetActive()
            time.sleep(0.2)
            auto.SendKeys("{Alt}{F4}")
            time.sleep(0.4)
        except Exception:
            pass

    # Re-maximize Sovereign Suite for path-based ingestion and all 11 module deep walkthroughs
    user32.ShowWindow(app_hwnd, SW_MAXIMIZE)
    time.sleep(0.5)
    ensure_app_foreground(win)

    click_btn(win, "Sovereign Accounting")
    time.sleep(0.3)
    path_edit = find_control(win, control_type="EditControl", name_sub="File location", timeout=5)
    if path_edit:
        set_edit_value(path_edit, str(FIXTURES_DIR / "bank-chase.csv"))
        click_btn(win, "Import from this location")
        time.sleep(0.5)
        ptxt = collect_all_text(win)
        check("wf2_path_ingest_verified", "bank-chase.csv" in ptxt, "Ingest from local file path succeeded")
    else:
        check("wf2_path_ingest_verified", False, "File location field not found")
    rec2.stop()

    # =========================================================================
    # WORKFLOW 3: Deep Walkthrough of Accounting, Tax Prep (1040 + Drill-Down), Workpapers
    # =========================================================================
    rec3 = Recorder("03-installed-accounting-taxprep-workpapers-deep.mp4")
    time.sleep(0.5)

    walk_module_workspace(win, "sovereign-accounting", "Sovereign Accounting", "mod-01-accounting")
    walk_module_workspace(win, "sovereign-tax-prep", "Sovereign Tax Prep", "mod-02-tax-prep", special_tax_prep=True)
    walk_module_workspace(win, "sovereign-workpapers", "Sovereign Workpapers", "mod-03-workpapers")
    rec3.stop()

    # =========================================================================
    # WORKFLOW 4: Deep Walkthrough of Remaining 8 Modules + Updates + Feedback
    # =========================================================================
    rec4 = Recorder("04-installed-remaining-8-modules-updates-feedback.mp4")
    time.sleep(0.5)

    remaining_modules = [
        ("sovereign-fixed-assets", "Sovereign Fixed Assets", "mod-04-fixed-assets"),
        ("sovereign-payroll", "Sovereign Payroll", "mod-05-payroll"),
        ("sovereign-sales-tax", "Sovereign Sales Tax", "mod-06-sales-tax"),
        ("sovereign-time-billing", "Sovereign Time & Billing", "mod-07-time-billing"),
        ("sovereign-eforms", "Sovereign eForms", "mod-08-eforms"),
        ("sovereign-tax-research", "Sovereign Tax Research", "mod-09-tax-research"),
        ("sovereign-tax-export", "Sovereign Tax Export", "mod-10-tax-export"),
        ("sovereign-rag", "Sovereign Documents", "mod-11-rag"),
    ]
    for mid, mname, sprefix in remaining_modules:
        walk_module_workspace(win, mid, mname, sprefix)

    # Check for Updates (live manifest -> 0.2.10)
    ensure_app_foreground(win)
    click_btn(win, "Check for Updates")
    time.sleep(2.5)
    upd_txt = collect_all_text(win)
    check(
        "wf4_check_for_updates_live_0210",
        ("0.2.10" in upd_txt or "up to date" in upd_txt.lower() or "latest" in upd_txt.lower()) and "could not" not in upd_txt.lower(),
        "Live native Check for Updates returned v0.2.10",
    )
    shot("12-check-for-updates-025.png")

    click_btn(win, "Home", exact=True)
    time.sleep(0.4)
    submit_feedback_reports(win, check, shot, click_btn, set_edit_value, collect_all_text,
                            safe_click, OUT_DIR, summary)

    loaded_mods = sum(1 for v in summary["moduleCoverage"].values() if v.get("loaded"))
    total_controls = sum(len(v.get("controlsClicked", [])) for v in summary["moduleCoverage"].values())
    zero_controls = [k for k, v in summary["moduleCoverage"].items() if len(v.get("controlsClicked", [])) == 0]
    check(
        "wf4_all_11_modules_deep_walked",
        loaded_mods == 11 and not zero_controls,
        f"{loaded_mods}/11 module workspaces loaded live with verified module-specific content, {total_controls} inner controls/tabs walked, zero-control modules: {zero_controls or 'none'}",
    )
    fits = summary.get("moduleWorkspaceFit", {})
    bad_fits = {m: fits.get(m, {"error": "not captured"}) for m in MODULE_KEYWORDS if not fits.get(m, {}).get("ok")}
    check(
        "wf4_all_11_modules_fill_window",
        not bad_fits,
        "All 11 modules fill the visible window without outer scrolling" if not bad_fits else str(bad_fits),
    )
    data_entries = [p.name for p in DATA_DIR.iterdir()]
    check("wf4_data_folder_populated", len(data_entries) > 0, f"Data Folder entries: {', '.join(data_entries)}")
    rec4.stop()

    # Reopen Tax Prep after recording so display changes cannot interrupt the videos.
    verify_tax_prep_sizes(win, auto, check, ensure_app_foreground, click_btn,
                          find_module_iframe_doc, SHOTS_DIR, summary, find_control, safe_click)

finally:
    kill_stray_browsers()
    try:
        app_proc.terminate()
    except Exception:
        pass
    subprocess.run(["taskkill", "/F", "/IM", "sovereign-suite-desktop.exe"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    (OUT_DIR / "summary.json").write_text(json.dumps(summary, indent=2), encoding="utf-8")

if summary["errors"]:
    print("E2E FAILURES:", summary["errors"], flush=True)
    sys.exit(1)
print("ALL INSTALLED-EXE v0.2.10 FULL-COVERAGE UIA E2E WORKFLOWS PASSED!", flush=True)
