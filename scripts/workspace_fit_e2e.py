"""Verify that opened modules fill the desktop window without scrolling the shell."""
import tax_prep_views_e2e as views


def shell_document(win):
    stack = [win]
    while stack:
        ctrl = stack.pop()
        try:
            if ctrl.ControlTypeName == "DocumentControl":
                return ctrl
            stack.extend(reversed(ctrl.GetChildren()))
        except Exception:
            continue
    raise RuntimeError("Desktop shell document not found")


MAX_TOP_OFFSET = 180


def update_banner_allowance(shell_doc, frame):
    """Space taken by a visible "Update ready" banner above the module.

    The older version under test shows this banner once a newer release is
    published. Discount only the banner itself (plus its 12 px gap), capped at
    20% of the shell height, which is the banner's CSS maximum. The normal
    180 px limit still applies to everything else.
    """
    shell = shell_doc.BoundingRectangle
    stack = list(shell_doc.GetChildren())
    while stack:
        ctrl = stack.pop()
        try:
            kind = ctrl.ControlTypeName
            if kind == "DocumentControl":
                continue  # Never use controls inside the module iframe.
            automation_id = getattr(ctrl, "AutomationId", "") or ""
            name = (ctrl.Name or "").strip()
            is_banner = automation_id == "update-banner"
            banner = ctrl if is_banner else None
            if banner is None and kind == "ButtonControl" and name.startswith("Download Sovereign-Suite-Setup-"):
                # The download button sits in a row inside the banner.
                row = ctrl.GetParentControl()
                candidate = row.GetParentControl() if row is not None else None
                if candidate is not None:
                    banner = candidate
            if banner is not None:
                b = banner.BoundingRectangle
                height = b.bottom - b.top
                shell_height = shell.bottom - shell.top
                cap = int(shell_height * 0.20)
                if (height > 0 and b.top >= shell.top and b.bottom <= frame.top
                        and height <= cap + 2):
                    return height + 12
            stack.extend(reversed(ctrl.GetChildren()))
        except Exception:
            # intentional-fallback: UIA nodes disappear during re-render; no allowance
            # is granted for this node, which keeps the stricter limit.
            continue
    return 0


def check_workspace_fit(win, doc, find_control):
    shell_doc = shell_document(win)
    shell = shell_doc.BoundingRectangle
    frame = doc.BoundingRectangle
    w = win.BoundingRectangle
    bounds = [frame.left, frame.top, frame.right, frame.bottom]
    outer = [shell.left, shell.top, shell.right, shell.bottom]
    errors = []
    if frame.width() <= 0 or frame.height() <= 0:
        errors.append("module has no visible area")
    if (frame.left < shell.left - 2 or frame.top < shell.top - 2
            or frame.right > shell.right + 2 or frame.bottom > shell.bottom + 2):
        errors.append("module extends outside the desktop shell")
    if frame.bottom > w.bottom + 2 or frame.right > w.right + 2:
        errors.append("module extends outside the window")
    if frame.top - shell.top > MAX_TOP_OFFSET:
        allowance = update_banner_allowance(shell_doc, frame)
        if frame.top - shell.top - allowance > MAX_TOP_OFFSET:
            errors.append("module starts too far below the top of the window")
    if shell.bottom - frame.bottom > 40:
        errors.append("module does not fill the remaining window height")
    if shell.right - frame.right > 40:
        errors.append("module does not fill the available width")

    toggle = find_control(win, control_type="ButtonControl", exact_name="Import options", timeout=3)
    if toggle is None:
        errors.append("compact import toggle not found")
    else:
        t = toggle.BoundingRectangle
        if t.width() <= 0 or t.top < shell.top - 2 or t.bottom > frame.top + 2:
            errors.append("compact import toggle is not visible above the module")
    if errors:
        raise RuntimeError("; ".join(errors) + f"; module={bounds}, shell={outer}")
    return {"module": bounds, "shell": outer}


def check_worksheet_columns(doc):
    """All worksheet headers must be visible and aligned above their fixed columns."""
    names = ("Form / Line", "Description", "Computed", "Override", "Final Total", "Review")
    nodes = views._nodes(doc)
    headers = []
    for name in names:
        matches = []
        for ctrl, text in nodes:
            if text.casefold() == name.casefold():
                r = ctrl.BoundingRectangle
                if r.width() > 0 and r.height() > 0:
                    matches.append(r)
        headers.append(matches)

    # Select the row in which all header labels share the same vertical band.
    candidates = []
    for first in headers[0]:
        row = [first]
        for matches in headers[1:]:
            nearby = [r for r in matches if abs(r.top - first.top) <= 24 and r.left > row[-1].left]
            if not nearby:
                break
            row.append(min(nearby, key=lambda r: r.left))
        if len(row) == len(names):
            candidates.append(row)
    if not candidates:
        raise RuntimeError("Could not find all six worksheet column headers")
    row = candidates[0]
    d = doc.BoundingRectangle
    for name, r in zip(names, row):
        if r.left < d.left - 2 or r.right > d.right + 2:
            raise RuntimeError(f"Worksheet column {name!r} is outside the module: {[r.left, r.right]}")
    return {name: [r.left, r.top, r.right, r.bottom] for name, r in zip(names, row)}
