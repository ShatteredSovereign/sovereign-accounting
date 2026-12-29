"""Capture Tax Prep in the installed app at its default and minimum window sizes."""
import ctypes
from ctypes import wintypes
import re
import time

from PIL import Image, ImageGrab

import tax_prep_views_e2e as views

SIZES = (("default", 1400, 900), ("minimum", 1100, 720))


class DEVMODEW(ctypes.Structure):
    _fields_ = [
        ("dmDeviceName", ctypes.c_wchar * 32),
        ("dmSpecVersion", wintypes.WORD),
        ("dmDriverVersion", wintypes.WORD),
        ("dmSize", wintypes.WORD),
        ("dmDriverExtra", wintypes.WORD),
        ("dmFields", wintypes.DWORD),
        ("dmPositionX", wintypes.LONG),
        ("dmPositionY", wintypes.LONG),
        ("dmDisplayOrientation", wintypes.DWORD),
        ("dmDisplayFixedOutput", wintypes.DWORD),
        ("dmColor", wintypes.SHORT),
        ("dmDuplex", wintypes.SHORT),
        ("dmYResolution", wintypes.SHORT),
        ("dmTTOption", wintypes.SHORT),
        ("dmCollate", wintypes.SHORT),
        ("dmFormName", ctypes.c_wchar * 32),
        ("dmLogPixels", wintypes.WORD),
        ("dmBitsPerPel", wintypes.DWORD),
        ("dmPelsWidth", wintypes.DWORD),
        ("dmPelsHeight", wintypes.DWORD),
        ("dmDisplayFlags", wintypes.DWORD),
        ("dmDisplayFrequency", wintypes.DWORD),
        ("dmICMMethod", wintypes.DWORD),
        ("dmICMIntent", wintypes.DWORD),
        ("dmMediaType", wintypes.DWORD),
        ("dmDitherType", wintypes.DWORD),
        ("dmReserved1", wintypes.DWORD),
        ("dmReserved2", wintypes.DWORD),
        ("dmPanningWidth", wintypes.DWORD),
        ("dmPanningHeight", wintypes.DWORD),
    ]


def _api():
    u = ctypes.WinDLL("user32", use_last_error=True)
    u.GetWindowRect.argtypes = [wintypes.HWND, ctypes.POINTER(wintypes.RECT)]
    u.GetClientRect.argtypes = [wintypes.HWND, ctypes.POINTER(wintypes.RECT)]
    u.SetWindowPos.argtypes = [wintypes.HWND, wintypes.HWND, ctypes.c_int, ctypes.c_int,
                               ctypes.c_int, ctypes.c_int, wintypes.UINT]
    u.ShowWindow.argtypes = [wintypes.HWND, ctypes.c_int]
    u.EnumDisplaySettingsW.argtypes = [wintypes.LPCWSTR, wintypes.DWORD, ctypes.POINTER(DEVMODEW)]
    u.ChangeDisplaySettingsW.argtypes = [ctypes.POINTER(DEVMODEW), wintypes.DWORD]
    u.ChangeDisplaySettingsW.restype = wintypes.LONG
    u.SystemParametersInfoW.argtypes = [wintypes.UINT, wintypes.UINT, ctypes.c_void_p, wintypes.UINT]
    u.GetDpiForWindow.argtypes = [wintypes.HWND]
    u.GetDpiForWindow.restype = wintypes.UINT
    return u


def _rect(u, hwnd):
    r = wintypes.RECT()
    u.GetWindowRect(hwnd, ctypes.byref(r))
    return r.left, r.top, r.right, r.bottom


def _client(u, hwnd):
    r = wintypes.RECT()
    u.GetClientRect(hwnd, ctypes.byref(r))
    return r.right - r.left, r.bottom - r.top


def _work_area(u):
    r = wintypes.RECT()
    if not u.SystemParametersInfoW(0x0030, 0, ctypes.byref(r), 0):
        return 0, 0, u.GetSystemMetrics(0), u.GetSystemMetrics(1)
    return r.left, r.top, r.right, r.bottom


def _display_mode(u, index):
    dm = DEVMODEW()
    dm.dmSize = ctypes.sizeof(DEVMODEW)
    if u.EnumDisplaySettingsW(None, index & 0xFFFFFFFF, ctypes.byref(dm)):
        return dm
    return None


def _expand_display(u):
    original = _display_mode(u, -1)
    modes = []
    i = 0
    while i < 500:
        dm = _display_mode(u, i)
        if dm is None:
            break
        modes.append(dm)
        i += 1
    available = sorted({(m.dmPelsWidth, m.dmPelsHeight, m.dmBitsPerPel) for m in modes})
    print(f"[TAX PREP] Available display modes: {available}", flush=True)
    if original is None:
        return False, available
    if original.dmPelsWidth >= 1500 and original.dmPelsHeight >= 1000:
        return False, available
    candidates = [
        m for m in modes
        if m.dmPelsWidth >= 1440 and m.dmPelsHeight >= 960
        and m.dmPelsWidth <= 2560 and m.dmPelsHeight <= 1600
        and m.dmBitsPerPel == original.dmBitsPerPel
    ]
    candidates.sort(key=lambda m: m.dmPelsWidth * m.dmPelsHeight)
    for dm in candidates:
        dm.dmFields = 0x00080000 | 0x00100000
        if u.ChangeDisplaySettingsW(ctypes.byref(dm), 0) == 0:
            time.sleep(1)
            return True, available
    # Some virtual display drivers accept an unlisted mode; otherwise keep the current display.
    wanted = DEVMODEW.from_buffer_copy(original)
    wanted.dmPelsWidth = 1920
    wanted.dmPelsHeight = 1080
    wanted.dmFields = 0x00080000 | 0x00100000
    if u.ChangeDisplaySettingsW(ctypes.byref(wanted), 0) == 0:
        time.sleep(1)
        return True, available
    return False, available


def _move(u, hwnd, x, y):
    # SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE
    u.SetWindowPos(hwnd, None, int(x), int(y), 0, 0, 0x0001 | 0x0004 | 0x0010)
    time.sleep(0.15)


def _resize(u, hwnd, width, height):
    u.ShowWindow(hwnd, 9)
    time.sleep(0.4)
    scale = (u.GetDpiForWindow(hwnd) or 96) / 96.0
    target = (round(width * scale), round(height * scale))
    wl, wt, _, _ = _work_area(u)
    for _ in range(3):
        l, t, r, b = _rect(u, hwnd)
        cw, ch = _client(u, hwnd)
        outer_w = target[0] + (r - l - cw)
        outer_h = target[1] + (b - t - ch)
        u.SetWindowPos(hwnd, None, wl, wt, outer_w, outer_h, 0x0004 | 0x0040)
        time.sleep(0.8)
        if _client(u, hwnd) == target:
            break
    actual = _client(u, hwnd)
    if any(abs(a - e) > 2 for a, e in zip(actual, target)):
        raise RuntimeError(f"Window client size is {actual}, expected {target}")
    return actual


def _capture_window(u, hwnd):
    """Capture the whole window, panning across the display if the runner screen is smaller."""
    l, t, r, b = _rect(u, hwnd)
    width, height = r - l, b - t
    wl, wt, wr, wb = _work_area(u)
    if l >= wl and t >= wt and r <= wr and b <= wb:
        return ImageGrab.grab(bbox=(l, t, r, b)), "screen"

    canvas = Image.new("RGB", (width, height))
    aw, ah = wr - wl, wb - wt

    def offsets(total, visible):
        if total <= visible:
            return [0]
        result = list(range(0, total - visible, visible))
        result.append(total - visible)
        return result

    try:
        for oy in offsets(height, ah):
            for ox in offsets(width, aw):
                _move(u, hwnd, wl - ox, wt - oy)
                time.sleep(0.25)
                cl, ct, cr, cb = _rect(u, hwnd)
                if (cr - cl, cb - ct) != (width, height):
                    raise RuntimeError("Window changed size while capturing")
                x1, y1 = max(cl, wl), max(ct, wt)
                x2, y2 = min(cr, wr), min(cb, wb)
                tile = ImageGrab.grab(bbox=(x1, y1, x2, y2))
                canvas.paste(tile, (x1 - cl, y1 - ct))
    finally:
        _move(u, hwnd, l, t)
    return canvas, "screen tiles"


CURRENCY = re.compile(r"-?\$[0-9,]+\.[0-9]{2}")


def _form_rows(nodes):
    """Read rows from WebView2's accessibility tree, which flattens the row divs."""
    rows = []
    for i in range(len(nodes) - 3):
        ctrl, number = nodes[i]
        if ctrl.ControlTypeName != "TextControl" or not re.fullmatch(r"\d{1,2}[a-z]?", number):
            continue
        label, prior_name = nodes[i + 1], nodes[i + 2][1]
        if label[0].ControlTypeName != "TextControl" or not label[1]:
            continue
        if prior_name != "—" and not CURRENCY.fullmatch(prior_name):
            continue
        current, current_name = nodes[i + 3]
        current_value = current_name
        if current.ControlTypeName == "GroupControl" and i + 4 < len(nodes):
            current_value = nodes[i + 4][1] or current_name
        if not CURRENCY.fullmatch(current_value):
            continue
        rows.append({
            "line": number,
            "number": ctrl.BoundingRectangle,
            "label": label[0].BoundingRectangle,
            "prior": nodes[i + 2][0].BoundingRectangle,
            "current": current.BoundingRectangle,
        })
        if number == "38":
            break
    return rows


def check_form_columns(doc):
    """Verify Form 1040 prior-year and current-year amounts stay on fixed tracks."""
    nodes = views._nodes(doc)
    mast = views._find(nodes, views.MASTHEAD)
    if mast is None:
        raise RuntimeError("Form 1040 masthead not found")
    pane = views._form_pane(mast, doc) or doc
    rows = _form_rows(views._nodes(pane))
    if len(rows) < 50:
        raise RuntimeError(f"Found only {len(rows)} Form 1040 amount rows")

    rightmost = max(row["current"].right for row in rows)
    groups = {"main": [], "left paired": []}
    for row in rows:
        separated = row["line"] in ("2a", "3a", "4a", "5a", "6a") and row["current"].right < rightmost - 20
        groups["left paired" if separated else "main"].append(row)

    errors = []
    tracks = {}

    def track(name, values):
        if not values:
            return
        _, expected = values[0]
        bad = [(line, value) for line, value in values
               if any(abs(a - b) > 1 for a, b in zip(value, expected))]
        tracks[name] = {"edges": list(expected), "rows": len(values)}
        if bad:
            errors.append(f"{name}: expected {list(expected)}, mismatched {bad[:8]}")

    for group_name, group in groups.items():
        track(f"{group_name} prior-year text", [(r["line"], (r["prior"].right,)) for r in group])
        track(f"{group_name} current-year", [(r["line"], (r["current"].left, r["current"].right)) for r in group])

    for row in rows:
        line = row["line"]
        number, label, prior, current = row["number"], row["label"], row["prior"], row["current"]
        if any(r.width() <= 0 or r.height() <= 0 for r in (number, label, prior, current)):
            errors.append(f"Line {line} has an unrendered field")
        elif number.right > label.left + 1:
            errors.append(f"Line {line} number overlaps its description")
        elif label.right > prior.left + 1 or prior.right > current.left + 1:
            errors.append(f"Line {line} description or amount fields overlap")
    if errors:
        raise RuntimeError("; ".join(errors))
    return {"rows": len(rows), "tracks": tracks}


def _open_tax_prep(win, click_btn, find_control, safe_click, find_doc):
    """Select Tax Prep once: every sidebar click closes the embedded workspace."""
    click_btn(win, "Sovereign Tax Prep")
    time.sleep(0.6)
    opener = find_control(win, control_type="ButtonControl", name_sub="Open module workspace", timeout=6)
    if opener is None or not safe_click(opener):
        raise RuntimeError("Could not activate Open module workspace for Sovereign Tax Prep")
    doc = find_doc(win, timeout=18)
    if doc is None:
        raise RuntimeError("Tax Prep module did not load")
    return doc


def _module_outside(win, doc):
    w, d = win.BoundingRectangle, doc.BoundingRectangle
    return d.bottom > w.bottom - 4 or d.top < w.top


def _reveal_module(win, doc):
    """Scroll the desktop shell beneath the module's import controls into view."""
    if not _module_outside(win, doc):
        return
    ctrl = doc
    for _ in range(30):
        try:
            ctrl = ctrl.GetParentControl()
        except Exception:
            break
        if ctrl is None:
            break
        try:
            pat = views._pattern(ctrl, "GetScrollPattern")
            if pat is not None and pat.VerticallyScrollable:
                pat.SetScrollPercent(-1, 100)
                time.sleep(0.5)
                print(f"[TAX PREP] Scrolled shell container {ctrl.ControlTypeName}", flush=True)
                if not _module_outside(win, doc):
                    return
        except Exception as exc:
            print(f"[TAX PREP] Shell scroll pattern failed: {exc}", flush=True)
        if ctrl.ControlTypeName == "WindowControl" or views._same(ctrl, win):
            break

    # The margin between the sidebar and the module belongs to the outer .content panel.
    u = _api()
    for _ in range(12):
        if not _module_outside(win, doc):
            return
        w, d = win.BoundingRectangle, doc.BoundingRectangle
        x = d.left - 10
        y = min(u.GetSystemMetrics(1) - 60, w.bottom - 80)
        before = d.top
        views._wheel(x, y, 1)
        time.sleep(0.2)
        if abs(doc.BoundingRectangle.top - before) < 2:
            time.sleep(0.4)
            if abs(doc.BoundingRectangle.top - before) < 2:
                break
    if _module_outside(win, doc):
        item = views._pattern(doc, "GetScrollItemPattern")
        if item is not None:
            item.ScrollIntoView()
            time.sleep(0.4)
    w, d = win.BoundingRectangle, doc.BoundingRectangle
    print(f"[TAX PREP] Module bounds {[d.left, d.top, d.right, d.bottom]}, window {[w.left, w.top, w.right, w.bottom]}", flush=True)
    if _module_outside(win, doc):
        raise RuntimeError("Could not scroll the desktop shell to show the entire Tax Prep module")


def _ancestors(doc, target):
    rows = []
    for start in (target,):
        ctrl = start
        for _ in range(45):
            if ctrl is None:
                break
            try:
                r = ctrl.BoundingRectangle
                pat = views._pattern(ctrl, "GetScrollPattern")
                rows.append({
                    "type": ctrl.ControlTypeName,
                    "name": (ctrl.Name or "")[:100],
                    "rect": [r.left, r.top, r.right, r.bottom],
                    "scrollable": bool(pat is not None and pat.VerticallyScrollable),
                })
                ctrl = ctrl.GetParentControl()
            except Exception:
                break
    return rows


def verify_tax_prep_sizes(win, auto, check, foreground, click_btn, find_doc, shots_dir, summary,
                          find_control, safe_click):
    u = _api()
    hwnd = win.NativeWindowHandle
    results = {}
    summary["taxPrepWindowSizes"] = results
    changed = False
    try:
        foreground(win)
        changed, modes = _expand_display(u)
        summary["taxPrepDisplay"] = {
            "changed": changed,
            "available": modes,
            "width": u.GetSystemMetrics(0),
            "height": u.GetSystemMetrics(1),
        }
        _open_tax_prep(win, click_btn, find_control, safe_click, find_doc)
        for size, width, height in SIZES:
            failures = []
            info = {"requested": [width, height], "screenshots": []}
            results[size] = info
            try:
                info["client"] = list(_resize(u, hwnd, width, height))
                foreground(win)
                doc = find_doc(win, timeout=10)
                if doc is None:
                    raise RuntimeError("Tax Prep module did not load")

                def save(name):
                    d = doc.BoundingRectangle
                    screen_w, screen_h = u.GetSystemMetrics(0), u.GetSystemMetrics(1)
                    views.os_move(min(screen_w - 2, max(10, d.left - 60)), min(screen_h - 50, max(10, d.top + 20)))
                    time.sleep(0.4)
                    image, method = _capture_window(u, hwnd)
                    image.save(shots_dir / name)
                    summary["screenshots"].append(name)
                    info["screenshots"].append(name)
                    info["capture"] = method

                def visibility(target, label):
                    top = views._content_top(doc, views._nodes(doc))
                    d = doc.BoundingRectangle
                    w = win.BoundingRectangle
                    r = target.BoundingRectangle
                    upper = max(top - 12, w.top)
                    lower = min(d.bottom, w.bottom) + 2
                    if label != views.WS_HEADING:
                        pane = views._form_pane(target, doc)
                        if pane is not None:
                            p = pane.BoundingRectangle
                            upper = max(upper, p.top - 2)
                            lower = min(lower, p.bottom + 2)
                    return r.width() > 0 and r.height() > 0 and r.top >= upper and r.bottom <= lower

                def capture(label, name, first=False):
                    try:
                        foreground(win)
                        _reveal_module(win, doc)
                        target = views._show(doc, label, auto, start_of_form=first)
                        _reveal_module(win, doc)
                        if not visibility(target, label):
                            time.sleep(0.6)
                            target = views._show(doc, label, auto, start_of_form=first)
                            _reveal_module(win, doc)
                        save(name)
                        r = target.BoundingRectangle
                        if not visibility(target, label):
                            info.setdefault("visibilityFailures", {})[name] = _ancestors(doc, target)
                            failures.append(f"{name}: {label!r} not fully visible at {[r.left, r.top, r.right, r.bottom]}")
                    except Exception as exc:
                        failures.append(f"{name}: {exc}")

                _reveal_module(win, doc)

                views._open(doc, views.GOV_TAB, views.GOV_REQUIRED, {
                    "foreground": foreground, "win": win, "clicked": [],
                })
                capture(views.MASTHEAD, f"mod-02-tax-prep-{size}-1040.png", first=True)
                capture("Taxable interest. Attach Sch. B if required", f"mod-02-tax-prep-{size}-1040-lines.png")
                capture("Estimated tax penalty (see instructions)", f"mod-02-tax-prep-{size}-1040-end.png")
                try:
                    info["alignment"] = check_form_columns(doc)
                except Exception as exc:
                    failures.append(f"Column alignment: {exc}")

                views._open(doc, views.WS_TAB, (views.WS_HEADING, "Double-click any line to drill down"), {
                    "foreground": foreground, "win": win, "clicked": [],
                })
                capture(views.WS_HEADING, f"mod-02-tax-prep-{size}-worksheets.png")
                if _client(u, hwnd) != tuple(info["client"]):
                    failures.append(f"Window changed size during capture: {_client(u, hwnd)}")
                a = shots_dir / f"mod-02-tax-prep-{size}-1040.png"
                b = shots_dir / f"mod-02-tax-prep-{size}-worksheets.png"
                if not a.exists() or not b.exists() or views._sha(a) == views._sha(b):
                    failures.append("Form 1040 and worksheets screenshots are missing or identical")
            except Exception as exc:
                failures.append(str(exc))
                name = f"mod-02-tax-prep-{size}-failure.png"
                try:
                    image, _ = _capture_window(u, hwnd)
                    image.save(shots_dir / name)
                    summary["screenshots"].append(name)
                except Exception as capture_error:
                    failures.append(f"Could not save failure screenshot: {capture_error}")
            check(
                f"mod_tax_prep_{size}_window",
                not failures,
                "; ".join(failures) if failures else
                f"{size.capitalize()} window {width}x{height}: Form 1040 and worksheets captured; Form 1040 amount columns aligned",
            )
    except Exception as exc:
        for size, _, _ in SIZES:
            if f"mod_tax_prep_{size}_window" not in summary["checks"]:
                check(f"mod_tax_prep_{size}_window", False, str(exc))
    finally:
        if changed:
            u.ChangeDisplaySettingsW(None, 0)
            time.sleep(0.5)
        u.ShowWindow(hwnd, 3)
        time.sleep(0.5)
        foreground(win)
