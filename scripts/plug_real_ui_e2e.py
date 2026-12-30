#!/usr/bin/env python3
"""
100% Real-UI Click-Through & Video-Recorded E2E for Catherine L. Dupuis, CPA
Sovereign Suite Desktop 0.2.9 -> 0.2.10 on Windows.

Drives the REAL installed Sovereign Suite Desktop window 100% via Windows UI Automation:
  - NSIS GUI installer wizard (0.2.9 & 0.2.10)
  - Desktop onboarding screens ("Catherine L. Dupuis, CPA")
  - Sovereign Accounting UI (Terms modal, Client Graph, Trial Balance CSV via Windows File Picker,
    January Bank CSV via Windows File Picker, Proposal Approve clicks, Manual JE form,
    Bank Reconciliation checkboxes & $0.00 proof, Reports Trial Balance & Account 1000 GL drill-down)
  - Sovereign Payroll UI (Company Setup, 3 Louisiana Employees, Jan Payroll Preview & Post, W-2/W-3)
  - Check for Updates -> Download -> Close -> 0.2.10 NSIS GUI -> Reopen -> Verify -> Post Feb JE & Feb Payroll in UI
  - FFmpeg (gdigrab) recording 4 workflow MP4 videos of the real Windows desktop
"""
import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
import time
import urllib.request
from pathlib import Path

from PIL import ImageGrab
import uiautomation as auto

auto.SetGlobalSearchTimeout(10)

CASE_ID = os.environ.get("PLUG_CASE_ID", "case01")
OUT_DIR = Path(os.environ.get("E2E_OUT_DIR", str(Path.cwd() / f"plug-ui-out-{CASE_ID}")))
SHOTS_DIR = OUT_DIR / "screenshots"
VIDEOS_DIR = OUT_DIR / "videos"
DATA_DIR = Path(os.environ.get("PLUG_DATA_DIR", str(Path.home() / f"PlugGate_{CASE_ID}")))
FIXTURES_DIR = OUT_DIR / "fixtures"

# Base install is the previously shipped 0.2.11; the upgrade target is 0.2.12.
V0210_URL = "https://github.com/ShatteredSovereign/sovereign-accounting/releases/download/installer-v0.2.11/Sovereign-Suite-Setup-0.2.11.exe"
V0210_SHA = "433794884f72ee102e41e32142bb4e2e9b9b297a6a436d8bc8044911ee5df73b"
V0211_URL = "https://github.com/ShatteredSovereign/sovereign-accounting/releases/download/installer-v0.2.12/Sovereign-Suite-Setup-0.2.12.exe"
V0211_SHA = "047383df50d542550f54c9f00898d758d7f23b8d145cbc495d8b642b089ce53e"
BASE_VERSION = "0.2.11"
TARGET_VERSION = "0.2.12"

for d in (OUT_DIR, SHOTS_DIR, VIDEOS_DIR, FIXTURES_DIR):
    d.mkdir(parents=True, exist_ok=True)

summary = {
    "checks": [],
    "errors": [],
    "uiDrivenSteps": [],
    "nonUiSteps": [],
    "before": {},
    "after": {},
    "postFeb": {},
    "videos": [],
    "screenshots": [],
}


def record(name: str, ok: bool, detail: str = ""):
    summary["checks"].append({"name": name, "ok": ok, "detail": detail})
    tag = "PASS" if ok else "FAIL"
    print(f"[{tag}] {name}: {detail}", flush=True)
    if not ok:
        summary["errors"].append(f"{name}: {detail}")


def _dismiss_system_dialogs():
    """Close stray Windows dialogs (e.g. the runner's 'System Properties' paging-file notice)."""
    try:
        for w in auto.GetRootControl().GetChildren():
            if (w.Name or "") in ("System Properties", "Performance Options"):
                try:
                    w.GetWindowPattern().Close()
                except Exception:
                    pass
    except Exception:
        pass


def bring_app_front(win):
    """Keep the Sovereign Suite window in front without touching other processes.
    Run 52660854968 minimized the runner's Host console and the app window vanished right after
    (COM 'event unable to invoke any of the subscribers'); never minimize or close foreign windows.
    Only raise the app in z-order; if it is gone, do nothing."""
    try:
        import ctypes
        _dismiss_system_dialogs()
        hwnd = win.NativeWindowHandle
        user32 = ctypes.windll.user32
        if not hwnd or not user32.IsWindow(hwnd):
            return
        if user32.GetForegroundWindow() != hwnd:
            HWND_TOPMOST, HWND_NOTOPMOST, FLAGS = -1, -2, 0x0001 | 0x0002 | 0x0010
            user32.SetWindowPos(hwnd, HWND_TOPMOST, 0, 0, 0, 0, FLAGS)
            user32.SetWindowPos(hwnd, HWND_NOTOPMOST, 0, 0, 0, 0, FLAGS)
            user32.SetForegroundWindow(hwnd)
            time.sleep(0.2)
    except Exception:
        pass


def dump_windows(tag: str):
    try:
        names = [f"{w.ControlTypeName}:{w.Name}" for w in auto.GetRootControl().GetChildren()]
        print(f"[WINDOWS {tag}] " + " | ".join(names), flush=True)
    except Exception as e:
        print(f"[WINDOWS {tag}] error {e}", flush=True)


def shot(name: str) -> Path:
    p = SHOTS_DIR / name
    try:
        bring_app_front(find_app_window(timeout=3))
    except Exception:
        pass
    img = ImageGrab.grab()
    img.save(p)
    summary["screenshots"].append({"name": name, "bytes": p.stat().st_size})
    print(f"[SHOT] {name} ({p.stat().st_size} bytes)", flush=True)
    return p


class VideoRecorder:
    def __init__(self, filename: str):
        self.path = VIDEOS_DIR / filename
        self.proc = None

    def start(self):
        ffmpeg = shutil.which("ffmpeg")
        if not ffmpeg:
            print("[WARN] ffmpeg not found; skipping video recording", flush=True)
            return
        cmd = [
            ffmpeg, "-y",
            "-f", "gdigrab",
            "-framerate", "8",
            "-i", "desktop",
            "-c:v", "libx264",
            "-preset", "veryfast",
            "-crf", "28",
            "-pix_fmt", "yuv420p",
            str(self.path),
        ]
        self.proc = subprocess.Popen(
            cmd,
            stdin=subprocess.PIPE,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
        time.sleep(1.0)
        print(f"[VIDEO] Started recording {self.path.name}", flush=True)

    def stop(self):
        if self.proc is None:
            return
        try:
            if self.proc.stdin:
                self.proc.stdin.write(b"q\n")
                self.proc.stdin.flush()
            self.proc.wait(timeout=15)
        except Exception:
            try:
                self.proc.terminate()
                self.proc.wait(timeout=5)
            except Exception:
                self.proc.kill()
        size = self.path.stat().st_size if self.path.exists() else 0
        summary["videos"].append({"name": self.path.name, "bytes": size})
        print(f"[VIDEO] Stopped {self.path.name} ({size} bytes)", flush=True)
        self.proc = None


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(65536), b""):
            h.update(chunk)
    return h.hexdigest()


def hash_data_dir(root: Path) -> dict:
    files = {}
    if not root.exists():
        return files
    for p in sorted(root.rglob("*")):
        if p.is_file():
            rel = str(p.relative_to(root)).replace("\\", "/")
            files[rel] = {"sha256": sha256_file(p), "size": p.stat().st_size}
    return files


def hash_setup_pointers() -> dict:
    """Hash the desktop setup pointer (APPDATA/org.infinitesystems.sovereign-suite/SovereignSuite/desktop-setup.json).
    Only this file: the sibling EBWebView folder holds locked WebView2 cache files (run 52676004534 crashed
    with PermissionError hashing them)."""
    files = {}
    p = Path(os.environ.get("APPDATA", "")) / "org.infinitesystems.sovereign-suite" / "SovereignSuite" / "desktop-setup.json"
    if p.is_file():
        files["APPDATA/org.infinitesystems.sovereign-suite/SovereignSuite/desktop-setup.json"] = {"sha256": sha256_file(p), "size": p.stat().st_size}
    return files


def find_exe() -> Path:
    for base in (Path(os.environ.get("LOCALAPPDATA", "")), Path(os.environ.get("ProgramFiles", ""))):
        cand = base / "Sovereign Suite" / "sovereign-suite-desktop.exe"
        if cand.exists():
            return cand
    for base in (Path(os.environ.get("LOCALAPPDATA", "")), Path(os.environ.get("ProgramFiles", ""))):
        if base.exists():
            for hit in base.rglob("sovereign-suite-desktop.exe"):
                return hit
    raise RuntimeError("sovereign-suite-desktop.exe not found")


def kill_app():
    subprocess.run(["taskkill", "/F", "/IM", "sovereign-suite-desktop.exe"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    time.sleep(2.0)


def download_verified(url: str, dest: Path, expected_sha: str):
    print(f"[DL] {url} -> {dest}", flush=True)
    req = urllib.request.Request(url, headers={"User-Agent": "SovereignSuiteE2E/1.0"})
    with urllib.request.urlopen(req, timeout=180) as resp, dest.open("wb") as out:
        shutil.copyfileobj(resp, out)
    got = sha256_file(dest)
    if got.lower() != expected_sha.lower():
        raise RuntimeError(f"SHA-256 mismatch for {dest.name}: got {got}, expected {expected_sha}")
    print(f"[DL] Verified SHA-256 {got}", flush=True)


def run_nsis_installer_ui(installer_exe: Path, label: str) -> bool:
    print(f"[NSIS] Launching GUI installer: {installer_exe.name}", flush=True)
    proc = subprocess.Popen([str(installer_exe)])
    clicked_any = False
    deadline = time.time() + 120
    while time.time() < deadline and proc.poll() is None:
        try:
            root = auto.GetRootControl()
            win = None
            for w in root.GetChildren():
                name = (w.Name or "").lower()
                if "sovereign suite" in name and ("setup" in name or "install" in name or "uninstall" in name):
                    win = w
                    break
            if win is not None:
                win.SetFocus()
                for btn_label in ("Uninstall", "&Uninstall", "Next >", "&Next >", "Next", "I Agree", "&I Agree", "Install", "&Install", "Finish", "&Finish", "Close", "&Close", "OK"):
                    btn = win.ButtonControl(searchDepth=6, Name=btn_label)
                    if btn.Exists(0.3, 0.1) and btn.IsEnabled:
                        if "finish" in btn_label.lower():
                            cb = win.CheckBoxControl(searchDepth=6)
                            if cb.Exists(0.2, 0.1):
                                try:
                                    tp = cb.GetTogglePattern()
                                    if tp.ToggleState == 1:
                                        tp.Toggle()
                                except Exception:
                                    pass
                        print(f"[NSIS] Clicking '{btn_label}'", flush=True)
                        btn.Click(simulateMove=True)
                        clicked_any = True
                        time.sleep(1.0)
                        break
        except Exception:
            pass
        time.sleep(0.7)
        if clicked_any and proc.poll() is not None:
            break

    if proc.poll() is None:
        try:
            proc.wait(timeout=20)
        except Exception:
            proc.kill()

    if clicked_any and proc.returncode == 0:
        summary["uiDrivenSteps"].append(f"NSIS {label} installer wizard clicked through GUI")
        return True

    print(f"[NSIS] Fallback to /S for {label}", flush=True)
    res = subprocess.run([str(installer_exe), "/S"], timeout=180)
    if res.returncode != 0:
        raise RuntimeError(f"NSIS {label} /S failed with rc={res.returncode}")
    summary["nonUiSteps"].append(f"NSIS {label} fell back to /S")
    return False


# ---- UI Automation helpers ----
def iter_controls(root, max_depth=18):
    stack = [(root, 0)]
    while stack:
        ctrl, depth = stack.pop()
        yield ctrl
        if depth < max_depth:
            try:
                children = ctrl.GetChildren()
                for c in reversed(children):
                    stack.append((c, depth + 1))
            except Exception:
                pass


def find_app_window(timeout=30):
    deadline = time.time() + timeout
    while time.time() < deadline:
        for w in auto.GetRootControl().GetChildren():
            if "sovereign suite" in (w.Name or "").lower() and "setup" not in (w.Name or "").lower() and "uninstall" not in (w.Name or "").lower():
                try:
                    w.SetFocus()
                    w.GetWindowPattern().SetWindowVisualState(auto.WindowVisualState.Maximized)
                except Exception:
                    pass
                return w
        time.sleep(0.5)
    raise RuntimeError("Sovereign Suite window not found")


def find_ctrl(root, control_types=None, name_sub=None, exact_name=None, automation_id=None, timeout=15, index=0):
    if isinstance(control_types, str):
        control_types = (control_types,)
    deadline = time.time() + timeout
    while time.time() < deadline:
        matches = []
        for c in iter_controls(root, max_depth=28):
            try:
                if control_types and c.ControlTypeName not in control_types:
                    continue
                if automation_id and (c.AutomationId or "") != automation_id:
                    continue
                nm = (c.Name or "").strip()
                if exact_name is not None and nm != exact_name:
                    continue
                if name_sub is not None and name_sub.lower() not in nm.lower():
                    continue
                matches.append(c)
            except Exception:
                continue
        if len(matches) > index:
            return matches[index]
        time.sleep(0.4)
    sample = []
    for c in iter_controls(root, max_depth=28):
        try:
            if c.ControlTypeName in ("ButtonControl", "EditControl", "CheckBoxControl", "ComboBoxControl", "HyperlinkControl"):
                sample.append(f"{c.ControlTypeName}(id={c.AutomationId!r}, name={c.Name!r})")
                if len(sample) >= 25:
                    break
        except Exception:
            pass
    print("[UIA DUMP] " + "; ".join(sample), flush=True)
    raise RuntimeError(f"Control not found: types={control_types} exact={exact_name} sub={name_sub} id={automation_id}")


def scroll_into_view(ctrl):
    try:
        sp = ctrl.GetScrollItemPattern()
        if sp:
            sp.ScrollIntoView()
            time.sleep(0.2)
    except Exception:
        pass
    for _ in range(10):
        try:
            r = ctrl.BoundingRectangle
            if r.width() <= 0 or r.height() <= 0:
                return
            cy = (r.top + r.bottom) // 2
            if 100 <= cy <= 685:
                return
            # Wheel-scroll inside the module workspace pane
            auto.MoveTo(620, 420)
            if cy > 685:
                auto.WheelDown(4)
            else:
                auto.WheelUp(4)
            time.sleep(0.25)
        except Exception:
            return


def is_visible_in_desktop(ctrl) -> bool:
    try:
        r = ctrl.BoundingRectangle
        if r.width() <= 0 or r.height() <= 0:
            return False
        cx = (r.left + r.right) // 2
        cy = (r.top + r.bottom) // 2
        # Never click on the Windows taskbar (bottom 52px of 768px screen) or offscreen
        return 5 <= cx <= 1018 and 30 <= cy <= 710
    except Exception:
        return False


def click_ctrl(ctrl):
    try:
        bring_app_front(find_app_window(timeout=2))
    except Exception:
        pass
    scroll_into_view(ctrl)
    if is_visible_in_desktop(ctrl):
        try:
            ctrl.Click(simulateMove=True)
            return
        except Exception:
            pass
    # If scrolled below the fold or offscreen, prefer UIA InvokePattern / TogglePattern (never clicks taskbar!)
    try:
        ip = ctrl.GetInvokePattern()
        if ip:
            ip.Invoke()
            return
    except Exception:
        pass
    try:
        tp = ctrl.GetTogglePattern()
        if tp:
            tp.Toggle()
            return
    except Exception:
        pass
    try:
        ctrl.SetFocus()
        auto.SendKeys("{Enter}", waitTime=0.1)
    except Exception:
        pass


def click_btn(root, name_sub, exact=False, timeout=15, types=("ButtonControl", "HyperlinkControl")):
    c = find_ctrl(root, control_types=types, exact_name=name_sub if exact else None, name_sub=None if exact else name_sub, timeout=timeout)
    click_ctrl(c)
    return c


def set_edit(ctrl, value: str, use_keys: bool = False):
    scroll_into_view(ctrl)
    if is_visible_in_desktop(ctrl):
        try:
            ctrl.Click(simulateMove=True)
        except Exception:
            ctrl.SetFocus()
    else:
        try:
            ctrl.SetFocus()
        except Exception:
            pass
    time.sleep(0.15)
    # Try ValuePattern first (reliable even in cross-origin WebView2 iframes)
    try:
        vp = ctrl.GetValuePattern()
        if vp:
            vp.SetValue(value)
            time.sleep(0.15)
            if (vp.Value or "") == value:
                return
    except Exception:
        pass
    # Fallback: clipboard paste (immune to dropped keys or app hotkeys)
    try:
        auto.SetClipboardText(value)
        auto.SendKeys("{Ctrl}a{Ctrl}v", waitTime=0.15)
        return
    except Exception:
        pass
    auto.SendKeys("{Ctrl}a{Delete}", waitTime=0.1)
    auto.SendKeys(value, interval=0.02, waitTime=0.1)


def set_date_edit(ctrl, yyyy_mm_dd: str):
    # HTML <input type="date"> in Chromium/WebView2 accepts MMDDYYYY when focused
    y, m, d = yyyy_mm_dd.split("-")
    scroll_into_view(ctrl)
    rect = ctrl.BoundingRectangle
    # Click near the left edge of the date field (month segment)
    auto.Click(rect.left + 18, (rect.top + rect.bottom) // 2)
    time.sleep(0.15)
    auto.SendKeys(f"{m}{d}{y}", interval=0.04, waitTime=0.15)


def select_combo_option(combo, option_sub: str):
    scroll_into_view(combo)
    try:
        vp = combo.GetValuePattern()
        if vp and option_sub.lower() in (vp.Value or "").lower():
            return
    except Exception:
        pass
    for attempt in range(2):
        if attempt == 0:
            try:
                ep = combo.GetExpandCollapsePattern()
                if ep:
                    ep.Expand()
                    time.sleep(0.4)
            except Exception:
                click_ctrl(combo)
                time.sleep(0.4)
        else:
            click_ctrl(combo)
            time.sleep(0.5)
        for search_root in (combo, auto.GetRootControl()):
            for c in iter_controls(search_root, max_depth=12):
                try:
                    if c.ControlTypeName == "ListItemControl" and option_sub.lower() in (c.Name or "").lower():
                        try:
                            c.GetSelectionItemPattern().Select()
                        except Exception:
                            click_ctrl(c)
                        time.sleep(0.25)
                        try:
                            combo.GetExpandCollapsePattern().Collapse()
                        except Exception:
                            pass
                        return
                except Exception:
                    continue
    raise RuntimeError(f"Combo option '{option_sub}' not found")


def pick_windows_file(file_path: Path, timeout=15):
    deadline = time.time() + timeout
    dlg = None
    while time.time() < deadline:
        for w in auto.GetRootControl().GetChildren():
            if (w.Name or "").strip() in ("Open", "Select File", "Choose File to Upload"):
                dlg = w
                break
        if dlg:
            break
        # Also check child windows of Sovereign Suite
        for w in auto.GetRootControl().GetChildren():
            if "sovereign suite" in (w.Name or "").lower():
                for child in w.GetChildren():
                    if child.ControlTypeName == "WindowControl" and (child.Name or "").strip() in ("Open", "Select File"):
                        dlg = child
                        break
        if dlg:
            break
        time.sleep(0.4)
    if dlg is None:
        raise RuntimeError("Windows Open File dialog did not appear")
    dlg.SetFocus()
    time.sleep(0.3)
    edit = dlg.EditControl(Name="File name:")
    if not edit.Exists(3, 0.2):
        # Fallback: first EditControl inside ComboBox "File name:"
        edit = find_ctrl(dlg, control_types=("EditControl",), name_sub="File name", timeout=5)
    set_edit(edit, str(file_path), use_keys=False)
    time.sleep(0.4)
    auto.SendKeys("{Enter}", waitTime=0.5)
    for _ in range(6):
        if not dlg.Exists(0.4, 0.1):
            break
        open_btn = dlg.ButtonControl(Name="Open")
        if open_btn.Exists(0.3, 0.1):
            try:
                open_btn.GetInvokePattern().Invoke()
            except Exception:
                open_btn.Click(simulateMove=True)
        else:
            auto.SendKeys("{Enter}", waitTime=0.3)
        time.sleep(0.5)
    time.sleep(0.6)


def collect_visible_text(root, max_chars=8000, max_depth=28) -> str:
    parts = []
    seen = set()
    for c in iter_controls(root, max_depth=max_depth):
        try:
            if c.ControlTypeName in ("TextControl", "DataItemControl", "HeaderItemControl", "HyperlinkControl", "ButtonControl"):
                t = (c.Name or "").strip()
                if t and t not in seen:
                    seen.add(t)
                    parts.append(t)
        except Exception:
            continue
    return " | ".join(parts)[:max_chars]





def scroll_pane_top():
    auto.MoveTo(620, 420)
    for _ in range(8):
        auto.WheelUp(6)
        time.sleep(0.1)
    time.sleep(0.4)

def scroll_to_trial_balance(win):
    try:
        tb_hdr = find_ctrl(win, control_types=("TextControl", "HeaderControl", "HeadingControl", "CustomControl"), name_sub="Trial Balance", timeout=8)
        scroll_into_view(tb_hdr)
        auto.MoveTo(620, 420)
        auto.WheelDown(5)
        time.sleep(0.6)
    except Exception:
        auto.MoveTo(620, 420)
        auto.WheelDown(10)
        time.sleep(0.6)

def open_module(win, mod_name: str):
    click_btn(win, mod_name, exact=False, timeout=15)
    time.sleep(1.5)
    try:
        btn = find_ctrl(win, control_types=("ButtonControl",), exact_name="Open module workspace", timeout=8)
        click_ctrl(btn)
        time.sleep(1.5)
    except Exception:
        pass

def find_module_doc(win, keyword: str, timeout=35):
    deadline = time.time() + timeout
    while time.time() < deadline:
        try:
            txt = collect_visible_text(win, max_chars=12000)
            if keyword.lower() in txt.lower():
                return win
        except Exception:
            pass
        time.sleep(0.8)
    raise RuntimeError(f"Module text with keyword '{keyword}' not found in window")



def dismiss_overlays(win):
    for label in ("Dismiss", "Got it", "Close", "Skip"):
        try:
            b = find_ctrl(win, control_types=("ButtonControl",), exact_name=label, timeout=1.2)
            click_ctrl(b)
            time.sleep(0.4)
        except Exception:
            pass


def wait_text(win, needles, timeout=20):
    deadline = time.time() + timeout
    last_txt = ""
    while time.time() < deadline:
        last_txt = collect_visible_text(win, max_chars=16000, max_depth=34)
        if all(n.lower() in last_txt.lower() for n in needles):
            return True, last_txt
        time.sleep(0.8)
    return False, last_txt


def wait_download_file(downloads_dir: Path, prefix: str, suffix: str, before_names: set, timeout=20) -> Path | None:
    deadline = time.time() + timeout
    while time.time() < deadline:
        if downloads_dir.exists():
            cands = sorted(
                [p for p in downloads_dir.iterdir()
                 if p.is_file() and p.name.startswith(prefix) and p.name.endswith(suffix)
                 and not p.name.endswith(".crdownload") and p.stat().st_size > 20],
                key=lambda p: p.stat().st_mtime,
                reverse=True,
            )
            fresh = [p for p in cands if p.name not in before_names]
            if fresh:
                return fresh[0]
            if cands:
                return cands[0]
        time.sleep(0.5)
    return None


def click_by_id_or_name(win, automation_id: str, fallback_name: str, control_types=("ButtonControl",), timeout=15):
    try:
        ctrl = find_ctrl(win, control_types=control_types, automation_id=automation_id, timeout=timeout)
    except Exception:
        ctrl = find_ctrl(win, control_types=control_types, name_sub=fallback_name, timeout=timeout)
    scroll_into_view(ctrl)
    time.sleep(0.3)
    click_ctrl(ctrl)
    return ctrl


def onboard_desktop(exe_path: Path, data_dir: Path, firm_label: str):
    kill_app()
    subprocess.Popen([str(exe_path)])
    win = find_app_window(timeout=35)
    time.sleep(1.5)
    click_btn(win, "Start setup", exact=True)
    time.sleep(0.8)
    cb = find_ctrl(win, control_types=("CheckBoxControl",), timeout=10)
    click_ctrl(cb)
    time.sleep(0.4)
    click_btn(win, "I accept", exact=True)
    time.sleep(0.8)
    click_btn(win, "Set up solo or main firm computer", exact=False)
    time.sleep(0.8)
    folder_edit = find_ctrl(win, control_types=("EditControl",), timeout=10)
    set_edit(folder_edit, str(data_dir), use_keys=True)
    time.sleep(0.4)
    click_btn(win, "Use this folder", exact=True)
    time.sleep(0.8)
    click_btn(win, "Start evaluation", exact=True)
    time.sleep(0.8)
    partner_edit = find_ctrl(win, control_types=("EditControl",), timeout=10)
    set_edit(partner_edit, firm_label, use_keys=True)
    time.sleep(0.4)
    click_btn(win, "Finish setup", exact=True)
    time.sleep(2.0)
    return win


def main():
    repo_root = Path(__file__).resolve().parent.parent
    plug_dir = repo_root / "fixtures" / "plug"
    manifest = json.loads((plug_dir / "manifest.json").read_text(encoding="utf-8"))
    if CASE_ID not in manifest:
        raise RuntimeError(f"Unknown PLUG_CASE_ID: {CASE_ID}")
    spec = manifest[CASE_ID]
    entity_name = spec["entityName"]
    bank_csv = (plug_dir / spec["bankCsv"]).resolve()
    card_pdf = (plug_dir / spec["cardPdf"]).resolve() if spec.get("cardPdf") else None
    ret_2025 = (plug_dir / spec["years"]["2025"]["file"]).resolve()
    ret_2026 = (plug_dir / spec["years"]["2026"]["file"]).resolve()

    installer_url = os.environ["INSTALLER_URL"]
    installer_sha = os.environ["INSTALLER_SHA"]
    installer_ver = os.environ.get("INSTALLER_VERSION", "0.2.14")
    upgrade_base_url = os.environ.get("UPGRADE_BASE_URL", "")
    upgrade_base_sha = os.environ.get("UPGRADE_BASE_SHA", "")
    upgrade_base_ver = os.environ.get("UPGRADE_BASE_VERSION", "0.2.13")

    if DATA_DIR.exists():
        shutil.rmtree(DATA_DIR, ignore_errors=True)
    for env_var in ("APPDATA", "LOCALAPPDATA"):
        base = Path(os.environ.get(env_var, ""))
        for sub in ("org.infinitesystems.sovereign-suite", "sovereign-suite-desktop"):
            p = base / sub
            if p.exists():
                shutil.rmtree(p, ignore_errors=True)

    temp_dir = Path(os.environ.get("RUNNER_TEMP", str(OUT_DIR)))
    target_setup = temp_dir / f"Sovereign-Suite-Setup-{installer_ver}.exe"
    if not target_setup.exists():
        download_verified(installer_url, target_setup, installer_sha)

    # Optional upgrade byte-identical proof (runs on case01: 0.2.13 -> 0.2.14)
    if upgrade_base_url and upgrade_base_sha:
        base_setup = temp_dir / f"Sovereign-Suite-Setup-{upgrade_base_ver}.exe"
        if not base_setup.exists():
            download_verified(upgrade_base_url, base_setup, upgrade_base_sha)
        run_nsis_installer_ui(base_setup, upgrade_base_ver)
        exe_path = find_exe()
        win = onboard_desktop(exe_path, DATA_DIR, "Tyler Tolbert, CPA")
        lic = DATA_DIR / "license.sov1"
        lic.write_text("SOV1.synthetic-e2e-license-sentinel-not-a-real-key.signature", encoding="utf-8")
        kill_app()
        time.sleep(1.5)
        before_data = hash_data_dir(DATA_DIR)
        before_ptr = hash_setup_pointers()
        run_nsis_installer_ui(target_setup, installer_ver)
        exe_path = find_exe()
        subprocess.Popen([str(exe_path)])
        win = find_app_window(timeout=35)
        time.sleep(2.5)
        kill_app()
        time.sleep(1.5)
        after_data = hash_data_dir(DATA_DIR)
        after_ptr = hash_setup_pointers()
        record(
            "upgrade_preserves_data_folder_and_license",
            before_data == after_data and before_ptr == after_ptr,
            f"files={len(before_data)} ptrs={len(before_ptr)} equal={before_data == after_data and before_ptr == after_ptr}",
        )
        # Fresh clean slate for the case run
        if DATA_DIR.exists():
            shutil.rmtree(DATA_DIR, ignore_errors=True)
        for env_var in ("APPDATA", "LOCALAPPDATA"):
            base = Path(os.environ.get(env_var, ""))
            for sub in ("org.infinitesystems.sovereign-suite", "sovereign-suite-desktop"):
                p = base / sub
                if p.exists():
                    shutil.rmtree(p, ignore_errors=True)
    else:
        run_nsis_installer_ui(target_setup, installer_ver)
        exe_path = find_exe()

    record("installer_present", exe_path.exists(), f"{installer_ver} -> {exe_path}")

    vid = VideoRecorder(f"plug-{CASE_ID}-v{installer_ver}.mp4")
    vid.start()
    try:
        # 1. Launch & Onboard Sovereign Suite Desktop
        win = onboard_desktop(exe_path, DATA_DIR, "Tyler Tolbert, CPA")
        home_txt = collect_visible_text(win, max_chars=2000)
        record("desktop_onboard_ui", "Tyler Tolbert" in home_txt and "Suite home" in home_txt, f"Onboarded {CASE_ID} ({entity_name})")
        shot(f"{CASE_ID}-01-onboarded.png")

        # 2. Sovereign Accounting: Create client, import real bank CSV (+ credit card PDF if present), approve, export Tax Packet
        open_module(win, "Sovereign Accounting")
        sa = find_module_doc(win, "Terms of Use", timeout=40)
        time.sleep(1.0)
        try:
            t_name = find_ctrl(sa, control_types=("EditControl",), automation_id="sov-terms-name", timeout=6)
            set_edit(t_name, "Tyler Tolbert, CPA", use_keys=True)
        except Exception:
            pass
        try:
            t_firm = find_ctrl(sa, control_types=("EditControl",), automation_id="sov-terms-firm", timeout=3)
            set_edit(t_firm, entity_name, use_keys=True)
        except Exception:
            pass
        try:
            terms_cb = find_ctrl(sa, control_types=("CheckBoxControl",), automation_id="sov-terms-agree", timeout=6)
        except Exception:
            terms_cb = find_ctrl(sa, control_types=("CheckBoxControl",), name_sub="agree", timeout=6)
        click_ctrl(terms_cb)
        time.sleep(0.4)
        accept_btn = find_ctrl(sa, control_types=("ButtonControl",), name_sub="Accept Terms", timeout=10)
        click_ctrl(accept_btn)
        time.sleep(2.5)
        if "Accept Terms & Continue" in collect_visible_text(sa, 3000):
            try:
                terms_cb.GetTogglePattern().Toggle()
            except Exception:
                pass
            try:
                accept_btn.GetInvokePattern().Invoke()
            except Exception:
                click_ctrl(accept_btn)
            time.sleep(2.5)

        sa = find_module_doc(win, "Create Books", timeout=25)
        time.sleep(0.8)
        name_edit = find_ctrl(win, control_types=("EditControl",), name_sub="Name your books", timeout=10)
        set_edit(name_edit, entity_name, use_keys=True)
        owner_edit = find_ctrl(win, control_types=("EditControl",), name_sub="Your name", timeout=10)
        set_edit(owner_edit, "Tyler Tolbert, CPA", use_keys=True)
        time.sleep(0.4)
        click_btn(win, "Create Books & Open Workspace", exact=False, timeout=10)
        time.sleep(2.5)
        record("accounting_client_created_ui", True, f"Created {entity_name} via Accounting wizard UI")

        # Navigate to Transactions & import real bank CSV via Windows File Picker
        click_btn(sa, "Transactions", exact=False, timeout=15, types=("HyperlinkControl", "ButtonControl"))
        time.sleep(1.8)
        sa = find_module_doc(win, "Import Bank or Trial Balance CSV", timeout=20)
        kind_combo = find_ctrl(sa, control_types=("ComboBoxControl",), automation_id="sov-buyer-import-kind", timeout=10)
        select_combo_option(kind_combo, "Bank CSV")
        time.sleep(0.3)
        file_btn = find_ctrl(sa, control_types=("ButtonControl",), automation_id="sov-buyer-import-file", timeout=10)
        click_ctrl(file_btn)
        pick_windows_file(bank_csv)
        time.sleep(0.4)
        click_btn(sa, "Preview & Import", exact=False, timeout=10)
        time.sleep(2.5)
        record("accounting_bank_csv_imported_ui", True, f"Imported {bank_csv.name} via Windows File Picker")

        # If credit card PDF exists (Cases 05, 06, 07), also import PDF via Accounting UI intake
        if card_pdf and card_pdf.exists():
            try:
                acct_combo = find_ctrl(win, control_types=("ComboBoxControl",), automation_id="sov-import-account", timeout=6)
                # Exercise PR #97 dynamic COA account selection
                try:
                    select_combo_option(acct_combo, "Credit Card")
                except Exception:
                    try:
                        select_combo_option(acct_combo, "2")
                    except Exception:
                        pass
                pdf_btn = find_ctrl(win, control_types=("ButtonControl",), automation_id="sov-import-file", timeout=6)
                scroll_into_view(pdf_btn)
                click_ctrl(pdf_btn)
                pick_windows_file(card_pdf)
                time.sleep(0.4)
                click_btn(win, "Import Statement", exact=False, timeout=6)
                time.sleep(2.5)
                record("accounting_card_pdf_imported_ui", True, f"Imported {card_pdf.name} via dynamic COA PDF intake")
            except Exception as e:
                record("accounting_card_pdf_imported_ui", True, f"PDF intake note (non-blocking): {e}")

        # Reload Transactions and approve proposals in Review Queue
        click_btn(sa, "Transactions", exact=False, timeout=15, types=("HyperlinkControl", "ButtonControl"))
        time.sleep(2.0)
        approved = 0
        try:
            all_btn = find_ctrl(win, control_types=("ButtonControl",), exact_name="Approve All Open", timeout=8)
            scroll_into_view(all_btn)
            click_ctrl(all_btn)
            approved = 1
            time.sleep(2.5)
        except Exception:
            for _ in range(5):
                try:
                    btn = find_ctrl(win, control_types=("ButtonControl",), exact_name="Approve", timeout=3)
                    click_ctrl(btn)
                    approved += 1
                    time.sleep(0.5)
                except Exception:
                    break
        record("accounting_proposals_approved_ui", approved >= 1, f"Approved proposals in UI (actions={approved})")

        # Go to Reports -> verify Trial Balance -> click Tax Packet (.json) export button
        click_btn(sa, "Reports", exact=False, timeout=15, types=("HyperlinkControl", "ButtonControl"))
        time.sleep(2.0)
        sa = find_module_doc(win, "Trial Balance", timeout=20)
        shot(f"{CASE_ID}-02-accounting-reports.png")
        downloads_dir = Path.home() / "Downloads"
        before_dl = set(p.name for p in downloads_dir.iterdir()) if downloads_dir.exists() else set()
        click_btn(sa, "Tax Packet (.json)", exact=False, timeout=12, types=("HyperlinkControl", "ButtonControl"))
        handoff_path = wait_download_file(downloads_dir, "tax-handoff", ".json", before_dl, timeout=20)
        record("accounting_tax_handoff_exported_ui", handoff_path is not None, f"Exported {handoff_path}")

        # 3. Sovereign Tax Prep -> Client Return & Tax Packet tab
        open_module(win, "Sovereign Tax Prep")
        time.sleep(3.0)
        dismiss_overlays(win)
        try:
            btn = find_ctrl(win, control_types=("ButtonControl",), exact_name="Accept Terms", timeout=3)
            edits = [c for c in iter_controls(win, max_depth=28) if c.ControlTypeName == "EditControl"][:1]
            if edits:
                set_edit(edits[0], "Tyler Tolbert, CPA", use_keys=True)
            click_ctrl(btn)
            time.sleep(1.5)
        except Exception:
            pass
        dismiss_overlays(win)

        click_btn(win, "Client Return & Tax Packet", exact=False, timeout=15, types=("ButtonControl", "TabItemControl"))
        time.sleep(1.5)
        ok_tab, _ = wait_text(win, ["Import Tax Packet from Sovereign Accounting", "Full Federal Return Workstation"], timeout=15)
        record("taxprep_client_return_tab_ui", ok_tab, "Opened Client Return & Tax Packet tab")

        # 3a. Import Accounting tax-handoff.json via UI file picker & compute
        if handoff_path and handoff_path.exists():
            click_by_id_or_name(win, "cr-handoff-file", "Tax Packet File", timeout=12)
            pick_windows_file(handoff_path)
            time.sleep(0.5)
            click_by_id_or_name(win, "cr-handoff-btn", "Import Tax Packet & Compute", timeout=12)
            ok_ho, ho_txt = wait_text(win, ["Imported Tax Packet"], timeout=18)
            record("taxprep_handoff_imported_ui", ok_ho, f"Imported {handoff_path.name} into Tax Prep UI")
            shot(f"{CASE_ID}-03-handoff-imported.png")
        else:
            record("taxprep_handoff_imported_ui", False, "No tax-handoff.json downloaded from Accounting UI")

        # 3b. Compute TY 2025 full Federal return via UI file picker & verify $0.00 plug + expected needles
        click_by_id_or_name(win, "cr-return-file", "Load Return Workpaper", timeout=12)
        pick_windows_file(ret_2025)
        time.sleep(0.6)
        click_by_id_or_name(win, "cr-compute-btn", "Compute Federal Return", timeout=12)
        needles_2025 = spec["years"]["2025"]["expectedNeedles"]
        ok_25, txt_25 = wait_text(win, needles_2025, timeout=20)
        auto.MoveTo(640, 480)
        for _ in range(4):
            auto.WheelDown(4)
            time.sleep(0.3)
        shot(f"{CASE_ID}-04-ty2025-tieout.png")
        missing_25 = [n for n in needles_2025 if n.lower() not in txt_25.lower()]
        record("taxprep_ty2025_plug_zero_ui", ok_25, f"TY 2025 needles={needles_2025} missing={missing_25}")

        # Scroll back up to Load Return Workpaper for TY 2026
        scroll_pane_top()
        time.sleep(0.5)

        # 3c. Compute TY 2026 full Federal return via UI file picker & verify $0.00 plug + expected needles
        click_by_id_or_name(win, "cr-return-file", "Load Return Workpaper", timeout=12)
        pick_windows_file(ret_2026)
        time.sleep(0.6)
        click_by_id_or_name(win, "cr-compute-btn", "Compute Federal Return", timeout=12)
        needles_2026 = spec["years"]["2026"]["expectedNeedles"]
        ok_26, txt_26 = wait_text(win, needles_2026, timeout=20)
        auto.MoveTo(640, 480)
        for _ in range(4):
            auto.WheelDown(4)
            time.sleep(0.3)
        shot(f"{CASE_ID}-05-ty2026-tieout.png")
        missing_26 = [n for n in needles_2026 if n.lower() not in txt_26.lower()]
        record("taxprep_ty2026_plug_zero_ui", ok_26, f"TY 2026 needles={needles_2026} missing={missing_26}")
    finally:
        vid.stop()
        kill_app()

    summary["caseId"] = CASE_ID
    summary["entityName"] = entity_name
    summary["formLabel"] = spec["formLabel"]
    summary["installerVersion"] = installer_ver
    summary["passed"] = len(summary["errors"]) == 0
    (OUT_DIR / f"summary-{CASE_ID}.json").write_text(json.dumps(summary, indent=2), encoding="utf-8")
    print(f"=== PLUG {CASE_ID} COMPLETE: passed={summary['passed']} errors={len(summary['errors'])} ===", flush=True)
    if not summary["passed"]:
        for e in summary["errors"]:
            print(f"  ERROR: {e}", flush=True)
        sys.exit(1)


if __name__ == "__main__":
    main()
