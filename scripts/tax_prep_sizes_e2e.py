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


def check_form_columns(doc):
    """Verify every Form 1040 main-column prior-year and current-year box uses fixed tracks."""
    nodes = views._nodes(doc)
    mast = views._find(nodes, views.MASTHEAD)
    if mast is None:
        raise RuntimeError("Form 1040 masthead not found")
    pane = views._form_pane(mast, doc) or doc
    rows = []
    for ctrl, _ in views._nodes(pane):
        children = ctrl.GetChildren()
        if len(children) != 4:
            continue
        number = (children[0].Name or "").strip()
        if not re.fullmatch(r"\d{1,2}[a-z]?", number):
            continue
        label = (children[1].Name or "").strip()
        if not label:
            continue
        values = []
        for cell in children[2:]:
            text = (cell.Name or "").strip()
            if not text:
                text = "".join((c.Name or "").strip() for c in cell.GetChildren())
            values.append(text)
        if not re.fullmatch(r"-?\$[0-9,]+\.[0-9]{2}", values[1]):
            continue
        rows.append((number, children, values[1]))
        if number == "38":
            break
    if len(rows) < 50:
        raise RuntimeError(f"Found only {len(rows)} Form 1040 amount rows")

    main = []
    left = []
    rightmost = max(ch[3].BoundingRectangle.right for _, ch, _ in rows)
    for number, ch, value in rows:
        current = ch[3].BoundingRectangle
        # The left half of a paired row is a separate column, as on the IRS paper form.
        (main if abs(current.right - rightmost) < current.width() else left).append((number, ch, value))

    errors = []
    tracks = {}
    for column, name in ((2, "prior-year"), (3, "current-year")):
        groups = {"main": main, "left paired": left}
        for group_name, group in groups.items():
            boxes = []
            for number, ch, value in group:
                cell = ch[column]
                r = cell.BoundingRectangle
                if r.width() > 0 and r.height() > 0:
                    boxes.append((number, r.left, r.right))
            if not boxes:
                continue
            _, first_left, first_right = boxes[0]
            bad = [b for b in boxes if abs(b[1] - first_left) > 1 or abs(b[2] - first_right) > 1]
            tracks[f"{group_name} {name}"] = {"left": first_left, "right": first_right, "rows": len(boxes)}
            if bad:
                errors.append(f"{group_name} {name}: expected {first_left}-{first_right}, mismatched {bad[:8]}")
    for number, ch, _ in rows:
        label = ch[1].BoundingRectangle
        amount_cells = [c.BoundingRectangle for c in ch[2:] if c.BoundingRectangle.width() > 0]
        if amount_cells and label.right > min(c.left for c in amount_cells) + 1:
            errors.append(f"Line {number} description overlaps its amount fields")
    if errors:
        raise RuntimeError("; ".join(errors))
    return {"rows": len(rows), "tracks": tracks}


def verify_tax_prep_sizes(win, auto, check, foreground, click_btn, find_doc, shots_dir, summary):
    u = _api()
    hwnd = win.NativeWindowHandle
    results = {}
    summary["taxPrepWindowSizes"] = results
    changed = False
    try:
        foreground(win)
        click_btn(win, "Sovereign Tax Prep")
        time.sleep(1.0)
        changed, modes = _expand_display(u)
        summary["taxPrepDisplay"] = {
            "changed": changed,
            "available": modes,
            "width": u.GetSystemMetrics(0),
            "height": u.GetSystemMetrics(1),
        }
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

                def capture(label, name, first=False):
                    try:
                        target = views._show(doc, label, auto, start_of_form=first)
                        save(name)
                        top = views._content_top(doc, views._nodes(doc))
                        d = doc.BoundingRectangle
                        r = target.BoundingRectangle
                        # The window itself may extend beyond the physical test display,
                        # so compare against the module viewport captured in tiles.
                        visible = r.width() > 0 and r.height() > 0 and r.top >= top - 12 and r.bottom <= d.bottom + 2
                        if label != views.WS_HEADING:
                            pane = views._form_pane(target, doc)
                            if pane is not None:
                                p = pane.BoundingRectangle
                                visible = visible and r.top >= p.top - 2 and r.bottom <= p.bottom + 2
                        if not visible:
                            failures.append(f"{name}: {label!r} not fully visible at {[r.left, r.top, r.right, r.bottom]}")
                    except Exception as exc:
                        failures.append(f"{name}: {exc}")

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
                a = shots_dir / f"mod-02-tax-prep-{size}-1040.png"
                b = shots_dir / f"mod-02-tax-prep-{size}-worksheets.png"
                if not a.exists() or not b.exists() or views._sha(a) == views._sha(b):
                    failures.append("Form 1040 and worksheets screenshots are missing or identical")
            except Exception as exc:
                failures.append(str(exc))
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
