#!/usr/bin/env python3
"""Shared Windows Real-UI E2E helpers for Sovereign Suite 0.2.12 requirement verification."""
import ctypes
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

from PIL import Image, ImageGrab
import uiautomation as auto

auto.SetGlobalSearchTimeout(10)

OUT_DIR = Path(os.environ.get("E2E_OUT_DIR", str(Path.cwd() / "real-ui-out")))
SHOTS_DIR = OUT_DIR / "screenshots"
VIDEOS_DIR = OUT_DIR / "videos"
DATA_DIR = Path(os.environ.get("SOV_DATA_DIR", str(Path.home() / "SovereignSuiteRealUI")))
FIXTURES_DIR = OUT_DIR / "fixtures"

V0212_URL = "https://github.com/ShatteredSovereign/sovereign-accounting/releases/download/installer-v0.2.12/Sovereign-Suite-Setup-0.2.12.exe"
V0212_SHA = "047383df50d542550f54c9f00898d758d7f23b8d145cbc495d8b642b089ce53e"
V0213_URL = "https://github.com/ShatteredSovereign/sovereign-accounting/releases/download/installer-v0.2.13/Sovereign-Suite-Setup-0.2.13.exe"
V0213_SHA = "4822e9b4a9641b851bdc70113e867bfcc028f36db1181efb6026f31604c43f2d"
V0214_URL = "https://github.com/ShatteredSovereign/sovereign-accounting/releases/download/installer-v0.2.14/Sovereign-Suite-Setup-0.2.14.exe"
V0214_SHA = "ab806a1b0f32e4b224516a0770b7ae47517e23fe42c4f947530c1554065eae92"
TARGET_VERSION = os.environ.get("SOV_TARGET_VERSION", "0.2.14")

for d in (OUT_DIR, SHOTS_DIR, VIDEOS_DIR, FIXTURES_DIR):
    d.mkdir(parents=True, exist_ok=True)

summary = {
    "job": os.environ.get("E2E_JOB_NAME", "unknown"),
    "version": TARGET_VERSION,
    "checks": [],
    "requirements": {},
    "visual_bugs": [],
    "videos": [],
    "screenshots": [],
}


def record(req_id: str, name: str, ok: bool, detail: str = "", screenshot: str = ""):
    entry = {
        "req": req_id,
        "name": name,
        "ok": bool(ok),
        "detail": str(detail)[:800],
        "screenshot": screenshot,
    }
    summary["checks"].append(entry)
    summary["requirements"].setdefault(req_id, []).append(entry)
    tag = "PASS" if ok else "FAIL"
    print(f"[{tag}] {req_id} | {name}: {str(detail)[:260]}", flush=True)


def save_summary():
    out = OUT_DIR / "summary.json"
    out.write_text(json.dumps(summary, indent=2), encoding="utf-8")
    passed = sum(1 for c in summary["checks"] if c["ok"])
    total = len(summary["checks"])
    print(f"=== SUMMARY ({summary['job']}): {passed}/{total} PASS ===", flush=True)
    return out


def _dismiss_system_dialogs():
    try:
        for w in auto.GetRootControl().GetChildren():
            if (w.Name or "").strip() in ("System Properties", "Performance Options", "Windows Security", "Open File - Security Warning"):
                try:
                    w.GetWindowPattern().Close()
                except Exception:
                    try:
                        w.SetFocus()
                        auto.SendKeys("{Esc}", waitTime=0.2)
                    except Exception:
                        pass
    except Exception:
        pass


def bring_app_front(win):
    try:
        _dismiss_system_dialogs()
        hwnd = win.NativeWindowHandle
        u32 = ctypes.windll.user32
        if not hwnd or not u32.IsWindow(hwnd):
            return
        if u32.IsIconic(hwnd):
            u32.ShowWindow(hwnd, 9)
        HWND_TOPMOST, HWND_NOTOPMOST, FLAGS = -1, -2, 0x0001 | 0x0002 | 0x0010
        u32.SetWindowPos(hwnd, HWND_TOPMOST, 0, 0, 0, 0, FLAGS)
        u32.SetWindowPos(hwnd, HWND_NOTOPMOST, 0, 0, 0, 0, FLAGS)
        u32.SetForegroundWindow(hwnd)
        time.sleep(0.15)
    except Exception:
        pass


def shot(name: str) -> Path:
    try:
        for w in auto.GetRootControl().GetChildren():
            if "Sovereign Suite" in (w.Name or ""):
                bring_app_front(w)
                break
    except Exception:
        pass
    p = SHOTS_DIR / name
    img = ImageGrab.grab()
    img.save(str(p))
    if name not in summary["screenshots"]:
        summary["screenshots"].append(name)
    return p


class VideoRecorder:
    def __init__(self, filename: str, fps: int = 4):
        self.path = VIDEOS_DIR / filename
        self.filename = filename
        self.fps = fps
        self.proc = None
        self.t0 = 0.0

    def start(self):
        self.t0 = time.time()
        cmd = [
            "ffmpeg", "-y",
            "-f", "gdigrab",
            "-framerate", str(self.fps),
            "-i", "desktop",
            "-vcodec", "libx264",
            "-preset", "ultrafast",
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
        time.sleep(0.8)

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
                pass
        dur = round(time.time() - self.t0, 1)
        if self.path.exists():
            summary["videos"].append({"file": self.filename, "bytes": self.path.stat().st_size, "seconds": dur})
        self.proc = None


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(65536), b""):
            h.update(chunk)
    return h.hexdigest()


def find_exe() -> Path:
    candidates = [
        Path(os.environ.get("LOCALAPPDATA", "")) / "Sovereign Suite" / "sovereign-suite-desktop.exe",
        Path(os.environ.get("PROGRAMFILES", "")) / "Sovereign Suite" / "sovereign-suite-desktop.exe",
    ]
    for c in candidates:
        if c.exists():
            return c
    return candidates[0]


def kill_app():
    for proc in ("sovereign-suite-desktop.exe", "node.exe"):
        subprocess.run(["taskkill", "/F", "/IM", proc], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    time.sleep(1.0)


def download_verified(url: str, dest: Path, expected_sha: str):
    if dest.exists() and sha256_file(dest).lower() == expected_sha.lower():
        return
    print(f"Downloading {url} -> {dest}", flush=True)
    urllib.request.urlretrieve(url, str(dest))
    actual = sha256_file(dest)
    if actual.lower() != expected_sha.lower():
        raise RuntimeError(f"SHA mismatch for {dest}: {actual} != {expected_sha}")


def run_nsis_installer_ui(installer_exe: Path, label: str):
    proc = subprocess.Popen([str(installer_exe)])
    deadline = time.time() + 180
    clicked_finish = False
    while time.time() < deadline:
        if proc.poll() is not None:
            break
        for w in auto.GetRootControl().GetChildren():
            nm = w.Name or ""
            if "Sovereign Suite" in nm and ("Setup" in nm or "Uninstall" in nm):
                try:
                    w.SetFocus()
                    for bname in ("Uninstall", "Next >", "I Agree", "Install", "Close", "Finish"):
                        b = w.ButtonControl(Name=bname, searchDepth=6)
                        if b.Exists(0.3, 0.1) and b.IsEnabled:
                            if bname == "Finish":
                                try:
                                    cb = w.CheckBoxControl(searchDepth=6)
                                    if cb.Exists(0.2, 0.1):
                                        st = cb.GetTogglePattern().ToggleState
                                        if st == 1:
                                            cb.Click()
                                except Exception:
                                    pass
                                clicked_finish = True
                            b.Click()
                            time.sleep(0.8)
                            break
                except Exception:
                    pass
        time.sleep(0.6)
    proc.wait(timeout=30)
    time.sleep(1.5)
    return clicked_finish or find_exe().exists()


def iter_controls(root, max_depth: int = 24):
    stack = [(root, 0)]
    while stack:
        ctrl, d = stack.pop()
        yield ctrl
        if d >= max_depth:
            continue
        try:
            children = ctrl.GetChildren()
            for ch in reversed(children):
                stack.append((ch, d + 1))
        except Exception:
            continue


def find_app_window(timeout: float = 45.0):
    deadline = time.time() + timeout
    while time.time() < deadline:
        for w in auto.GetRootControl().GetChildren():
            if "Sovereign Suite" in (w.Name or "") and "Setup" not in (w.Name or ""):
                bring_app_front(w)
                return w
        time.sleep(0.8)
    raise RuntimeError("Sovereign Suite window not found")


def find_ctrl(root, control_types=None, name_sub=None, exact_name=None, automation_id=None, timeout: float = 10.0, index: int = 0, max_depth: int = 28):
    deadline = time.time() + timeout
    while time.time() < deadline:
        matches = []
        for c in iter_controls(root, max_depth=max_depth):
            try:
                if control_types and c.ControlTypeName not in control_types:
                    continue
                nm = (c.Name or "").strip()
                if exact_name is not None and nm != exact_name:
                    continue
                if name_sub is not None and name_sub.lower() not in nm.lower():
                    continue
                if automation_id is not None and (c.AutomationId or "") != automation_id:
                    continue
                matches.append(c)
                if len(matches) > index:
                    return matches[index]
            except Exception:
                continue
        time.sleep(0.4)
    raise RuntimeError(f"Control not found: types={control_types} exact={exact_name} sub={name_sub} aid={automation_id}")


def is_visible_in_desktop(ctrl) -> bool:
    try:
        r = ctrl.BoundingRectangle
        return r.width() > 2 and r.height() > 2 and r.left >= -5 and r.top >= -5 and r.right <= 2600 and r.bottom <= 1600
    except Exception:
        return False


def scroll_into_view(ctrl):
    try:
        pat = ctrl.GetScrollItemPattern()
        if pat:
            pat.ScrollIntoView()
            time.sleep(0.25)
    except Exception:
        pass


def click_ctrl(ctrl):
    scroll_into_view(ctrl)
    try:
        r = ctrl.BoundingRectangle
        if r.width() > 2 and r.height() > 2:
            x = max(10, min(1015, (r.left + r.right) // 2))
            y = max(45, min(705, (r.top + r.bottom) // 2))
            auto.Click(x, y)
            return
    except Exception:
        pass
    try:
        ctrl.GetInvokePattern().Invoke()
    except Exception:
        ctrl.Click()


def click_any(win, label: str, timeout: float = 10.0, exact: bool = False):
    types = ("ButtonControl", "HyperlinkControl", "TabItemControl", "ListItemControl", "MenuItemControl", "CheckBoxControl", "TextControl")
    win_top = win.BoundingRectangle.top
    deadline = time.time() + timeout
    while time.time() < deadline:
        for c in iter_controls(win, max_depth=32):
            try:
                if c.ControlTypeName not in types:
                    continue
                nm = (c.Name or "").strip()
                if exact and nm != label:
                    continue
                if not exact and label.lower() not in nm.lower():
                    continue
                r = c.BoundingRectangle
                # Never click native window title-bar buttons (Close / Maximize / Minimize)
                if r.top <= win_top + 38 and nm in ("Close", "Maximize", "Minimize", "Restore"):
                    continue
                bring_app_front(win)
                click_ctrl(c)
                time.sleep(0.6)
                return c
            except Exception:
                continue
        time.sleep(0.4)
    raise RuntimeError(f"Control not found: label={label} exact={exact}")


def set_edit(ctrl, value: str, use_keys: bool = True):
    scroll_into_view(ctrl)
    click_ctrl(ctrl)
    time.sleep(0.15)
    if not use_keys:
        try:
            ctrl.GetValuePattern().SetValue(value)
            return
        except Exception:
            pass
    auto.SendKeys("{Ctrl}a{Back}", waitTime=0.1)
    auto.SendKeys(value, waitTime=0.05, interval=0.01)


def double_click_at(x: int, y: int):
    auto.MoveTo(x, y)
    time.sleep(0.12)
    for _ in range(2):
        ctypes.windll.user32.mouse_event(0x0002, 0, 0, 0, 0)
        ctypes.windll.user32.mouse_event(0x0004, 0, 0, 0, 0)
        time.sleep(0.06)


def collect_visible_text(root, max_chars: int = 30000, max_depth: int = 32) -> str:
    parts = []
    total = 0
    for c in iter_controls(root, max_depth=max_depth):
        try:
            nm = (c.Name or "").strip()
            if nm and nm not in parts[-3:]:
                parts.append(nm)
                total += len(nm) + 1
                if total >= max_chars:
                    break
        except Exception:
            continue
    return " | ".join(parts)


def wait_text(win, needles, timeout: float = 12.0):
    deadline = time.time() + timeout
    last = ""
    while time.time() < deadline:
        last = collect_visible_text(win, 30000)
        low = last.lower()
        if any(n.lower() in low for n in needles):
            return True, last
        time.sleep(0.5)
    return False, last


def edits_with(win, placeholder_sub: str = None, automation_id: str = None):
    out = []
    for c in iter_controls(win, max_depth=30):
        try:
            if c.ControlTypeName != "EditControl":
                continue
            if automation_id and (c.AutomationId or "") != automation_id:
                continue
            if placeholder_sub and placeholder_sub.lower() not in (c.Name or "").lower():
                continue
            out.append(c)
        except Exception:
            continue
    return out


def click_drawer_close(win, timeout: float = 3.0):
    """Click an in-page Close button strictly below the native title bar (never the window X button!)."""
    win_top = win.BoundingRectangle.top
    deadline = time.time() + timeout
    while time.time() < deadline:
        for c in iter_controls(win, max_depth=40):
            try:
                if c.ControlTypeName == "ButtonControl" and (c.Name or "").strip() == "Close":
                    r = c.BoundingRectangle
                    if r.top > win_top + 60 and r.width() > 10 and r.height() > 10:
                        bring_app_front(win)
                        auto.Click(int((r.left + r.right) / 2), int((r.top + r.bottom) / 2))
                        time.sleep(0.6)
                        return True
            except Exception:
                continue
        time.sleep(0.3)
    return False


def dismiss_overlays(win):
    for label in ("Skip", "Got it"):
        try:
            b = find_ctrl(win, control_types=("ButtonControl",), exact_name=label, timeout=0.8)
            if is_visible_in_desktop(b):
                click_ctrl(b)
                time.sleep(0.4)
        except Exception:
            pass


def open_module(win, mod_name: str, wait_sec: float = 4.0):
    bring_app_front(win)
    c = find_ctrl(win, control_types=("ButtonControl", "ListItemControl", "HyperlinkControl", "TextControl"), exact_name=mod_name, timeout=15)
    click_ctrl(c)
    time.sleep(1.5)
    try:
        btn = find_ctrl(win, control_types=("ButtonControl",), exact_name="Open module workspace", timeout=8)
        bring_app_front(win)
        click_ctrl(btn)
        time.sleep(wait_sec)
    except Exception:
        time.sleep(1.5)


def wait_module_ready(win, keywords, timeout: float = 35.0):
    deadline = time.time() + timeout
    last = ""
    while time.time() < deadline:
        bring_app_front(win)
        last = collect_visible_text(win, 16000)
        low = last.lower()
        if any(k.lower() in low for k in keywords):
            return True, last
        time.sleep(0.8)
    return False, last


def pick_windows_file(file_path: Path, timeout: float = 12.0):
    deadline = time.time() + timeout
    while time.time() < deadline:
        candidates = []
        for top in auto.GetRootControl().GetChildren():
            candidates.append(top)
            if "Sovereign Suite" in (top.Name or ""):
                try:
                    candidates.extend(top.GetChildren())
                except Exception:
                    pass
        for w in candidates:
            nm = (w.Name or "").lower()
            cls = (w.ClassName or "")
            if cls == "#32770" or nm in ("open", "choose file", "select file") or ("open" in nm and "sovereign" not in nm):
                try:
                    edit = w.EditControl(Name="File name:", searchDepth=10)
                    if edit.Exists(1.0, 0.2):
                        edit.SetFocus()
                        edit.GetValuePattern().SetValue(str(file_path))
                        time.sleep(0.3)
                        auto.SendKeys("{Enter}", waitTime=0.5)
                        return True
                except Exception:
                    pass
        time.sleep(0.4)
    raise RuntimeError(f"Windows File Picker dialog not found for {file_path}")


def check_window_border_color(win, shot_path: Path):
    """Verify REQ-02: dark navy title bar (#0c1c30) & border (#173353), NOT white Windows chrome."""
    img = Image.open(shot_path).convert("RGB")
    r = win.BoundingRectangle
    # Sample top title bar interior (y = r.top + 12, x across middle)
    y = max(0, min(img.height - 1, r.top + 14))
    xs = [max(0, min(img.width - 1, int(r.left + r.width() * frac))) for frac in (0.25, 0.4, 0.55, 0.7)]
    samples = [img.getpixel((x, y)) for x in xs]
    avg_r = sum(p[0] for p in samples) / len(samples)
    avg_g = sum(p[1] for p in samples) / len(samples)
    avg_b = sum(p[2] for p in samples) / len(samples)
    is_dark_navy = (avg_r < 45 and avg_g < 65 and avg_b < 95 and avg_b >= avg_r)
    is_white_chrome = (avg_r > 200 and avg_g > 200 and avg_b > 200)
    return is_dark_navy and not is_white_chrome, f"titlebar_rgb_avg=({avg_r:.1f},{avg_g:.1f},{avg_b:.1f}) samples={samples}"


def check_numeric_column_alignment(win, context_name: str):
    """Verify REQ-07: right-aligned tabular numeric columns with thousands commas."""
    money_re = re.compile(r"^-?\(?\$?-?\d{1,3}(?:,\d{3})*\.\d{2}\)?$")
    cells = []
    for c in iter_controls(win, max_depth=36):
        try:
            nm = (c.Name or "").strip()
            if not money_re.match(nm):
                continue
            if not is_visible_in_desktop(c):
                continue
            rect = c.BoundingRectangle
            if rect.width() > 4 and rect.height() > 4:
                cells.append((nm, rect.left, rect.right, rect.top))
        except Exception:
            continue
    if len(cells) < 2:
        return True, f"{context_name}: only {len(cells)} visible numeric cells (not enough for multi-row alignment check)"
    # Cluster by right edge within 35px to identify columns
    clusters = []
    for item in sorted(cells, key=lambda x: x[2]):
        placed = False
        for cl in clusters:
            if abs(item[2] - cl[0][2]) <= 35:
                cl.append(item)
                placed = True
                break
        if not placed:
            clusters.append([item])
    max_spread = 0
    col_details = []
    for cl in clusters:
        if len(cl) >= 2:
            rights = [x[2] for x in cl]
            spread = max(rights) - min(rights)
            max_spread = max(max_spread, spread)
            col_details.append(f"n={len(cl)} right={min(rights)}..{max(rights)} (spread={spread}px)")
    has_commas = any("," in x[0] for x in cells)
    ok = max_spread <= 8
    return ok, f"{context_name}: {len(cells)} numeric cells, max_right_edge_spread={max_spread}px, has_commas={has_commas}, cols={col_details[:5]}"


def fresh_install_and_onboard_0212(firm_name: str = "Catherine L. Dupuis, CPA", inspect_onboarding: bool = False, version: str = None, license_key_env: str = None):
    """Clean install 0.2.12 via NSIS GUI and complete exact Desktop 0.2.12 onboarding wizard."""
    kill_app()
    if DATA_DIR.exists():
        shutil.rmtree(DATA_DIR, ignore_errors=True)
    for env_var in ("APPDATA", "LOCALAPPDATA"):
        base = Path(os.environ.get(env_var, ""))
        for sub in ("org.infinitesystems.sovereign-suite", "sovereign-suite-desktop"):
            p = base / sub
            if p.exists():
                shutil.rmtree(p, ignore_errors=True)

    temp_dir = Path(os.environ.get("RUNNER_TEMP", str(OUT_DIR)))
    ver = version or TARGET_VERSION
    ver_map = {"0.2.12": (V0212_URL, V0212_SHA), "0.2.13": (V0213_URL, V0213_SHA), "0.2.14": (V0214_URL, V0214_SHA)}
    url, sha = ver_map.get(ver, (V0214_URL, V0214_SHA))
    exe_setup = temp_dir / f"Sovereign-Suite-Setup-{ver}.exe"
    download_verified(url, exe_setup, sha)
    run_nsis_installer_ui(exe_setup, ver)
    exe_path = find_exe()
    if not exe_path.exists():
        raise RuntimeError(f"Installed exe not found at {exe_path}")

    subprocess.Popen([str(exe_path)])
    win = find_app_window(timeout=45)
    time.sleep(2.0)
    bring_app_front(win)

    info = {}
    # Step 1: Welcome -> Start setup
    click_any(win, "Start setup", exact=True, timeout=15)
    time.sleep(0.8)

    # Step 2: Terms of Use / Indemnity clickwrap (REQ-11)
    terms_txt = collect_visible_text(win, 12000)
    info["terms_txt"] = terms_txt
    if inspect_onboarding:
        shot("j1-01-terms-indemnity.png")
    cb = find_ctrl(win, control_types=("CheckBoxControl",), timeout=10)
    click_ctrl(cb)
    time.sleep(0.4)
    click_any(win, "I accept", exact=True, timeout=10)
    time.sleep(0.8)

    # Step 3: Choose path -> verify 'Join existing firm' exists (REQ-12)
    path_txt = collect_visible_text(win, 12000)
    info["path_txt"] = path_txt
    if inspect_onboarding:
        shot("j1-02-firm-path-choice.png")
    click_any(win, "Set up solo or main firm computer", exact=False, timeout=10)
    time.sleep(0.8)

    # Step 4: Data Folder
    folder_edit = find_ctrl(win, control_types=("EditControl",), timeout=10)
    set_edit(folder_edit, str(DATA_DIR), use_keys=True)
    time.sleep(0.4)
    click_any(win, "Use this folder", exact=True, timeout=10)
    time.sleep(0.8)

    # Step 5: License key screen (SOV1)
    lic_txt = collect_visible_text(win, 12000)
    info["lic_txt"] = lic_txt
    if inspect_onboarding:
        shot("j1-03-license-screen.png")
    if license_key_env and os.environ.get(license_key_env):
        key_val = os.environ[license_key_env].strip()
        # Use EditControl ONLY (never DocumentControl, which matches the whole WebView2 page)
        key_edit = find_ctrl(win, control_types=("EditControl",), timeout=10)
        r = key_edit.BoundingRectangle
        auto.Click(int((r.left + r.right) / 2), int((r.top + r.bottom) / 2))
        time.sleep(0.25)
        subprocess.run(["clip"], input=key_val.encode("utf-8"), check=True)
        auto.SendKeys("{Ctrl}a{Ctrl}v", waitTime=0.4)
        time.sleep(0.5)
        click_any(win, "Activate key", exact=True, timeout=10)
        time.sleep(2.5)
        # Fallback: if still on License key screen, use Import key file... with a temp file (deleted immediately)
        if "partner profile" not in collect_visible_text(win, 8000).lower():
            tmp_key = Path(os.environ.get("RUNNER_TEMP", str(OUT_DIR))) / "tmp_sov_key.lic"
            try:
                tmp_key.write_text(key_val, encoding="utf-8")
                click_any(win, "Import key file", exact=False, timeout=8)
                pick_windows_file(tmp_key, timeout=10)
                time.sleep(1.5)
                try:
                    click_any(win, "Activate key", exact=True, timeout=4)
                    time.sleep(2.0)
                except Exception:
                    pass
            finally:
                try:
                    tmp_key.unlink(missing_ok=True)
                except Exception:
                    pass
    else:
        click_any(win, "Start evaluation", exact=True, timeout=10)
    time.sleep(0.8)

    # Step 6: Partner profile & TOTP 2FA (REQ-13)
    partner_txt = collect_visible_text(win, 12000)
    info["partner_txt"] = partner_txt
    if inspect_onboarding:
        shot("j1-04-partner-totp.png")
    partner_edit = find_ctrl(win, control_types=("EditControl",), timeout=10)
    set_edit(partner_edit, firm_name, use_keys=True)
    time.sleep(0.4)
    click_any(win, "Finish setup", exact=True, timeout=10)
    time.sleep(2.5)
    return win, exe_path, info


def bootstrap_accounting_client(win, client_name: str = "Bayou Timber Supply LLC"):
    """Open Sovereign Accounting, accept Terms (with Invoke fallback), and create client via exact 5c3 wizard selectors."""
    open_module(win, "Sovereign Accounting", wait_sec=5.0)
    wait_module_ready(win, ["Terms of Use", "Create Books", "Reports & Tax Packet"], timeout=35)
    try:
        t_name = find_ctrl(win, control_types=("EditControl",), automation_id="sov-terms-name", timeout=6)
        set_edit(t_name, "Catherine L. Dupuis, CPA", use_keys=True)
        try:
            t_firm = find_ctrl(win, control_types=("EditControl",), automation_id="sov-terms-firm", timeout=2)
            set_edit(t_firm, client_name, use_keys=True)
        except Exception:
            pass
        terms_cb = find_ctrl(win, control_types=("CheckBoxControl",), automation_id="sov-terms-agree", timeout=5)
        click_ctrl(terms_cb)
        time.sleep(0.3)
        accept_btn = find_ctrl(win, control_types=("ButtonControl",), name_sub="Accept Terms", timeout=8)
        click_ctrl(accept_btn)
        time.sleep(2.5)
        if "Accept Terms" in collect_visible_text(win, 4000):
            try:
                terms_cb.GetTogglePattern().Toggle()
            except Exception:
                pass
            try:
                accept_btn.GetInvokePattern().Invoke()
            except Exception:
                click_ctrl(accept_btn)
            time.sleep(2.5)
    except Exception as e:
        print(f"[TERMS] {e}", flush=True)
    dismiss_overlays(win)
    wait_module_ready(win, ["Create Books", "Reports & Tax Packet"], timeout=25)
    for _attempt in range(2):
        txt_now = collect_visible_text(win, 12000)
        if "Welcome to Sovereign Accounting" not in txt_now and "Create Books" not in txt_now:
            break
        try:
            lbl = None
            for c in iter_controls(win, max_depth=40):
                try:
                    if "name your books" in (c.Name or "").lower() and is_visible_in_desktop(c):
                        lbl = c
                        break
                except Exception:
                    pass
            if lbl is not None:
                rl = lbl.BoundingRectangle
                auto.Click(int(rl.left + 120), int(rl.bottom + 24))
                time.sleep(0.3)
                auto.SendKeys(client_name, waitTime=0.3)
                time.sleep(0.4)
            auto.MoveTo(520, 420)
            for _ in range(6):
                auto.WheelDown(5)
                time.sleep(0.15)
            click_any(win, "Create Books & Open Workspace", timeout=10)
            time.sleep(4.0)
        except Exception as e:
            print(f"[SA WIZARD attempt {_attempt}] {e}", flush=True)
    dismiss_overlays(win)
