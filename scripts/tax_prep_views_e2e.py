"""Open, verify, and capture the Tax Prep IRS form and worksheet views in the installed app."""
import hashlib
import json
import re
import time

GOV_TAB = "Government Form Workstation"
WS_TAB = "Glass-Box Worksheets & Overrides"
MASTHEAD = "U.S. Individual Income Tax Return"
WS_HEADING = "Glass-Box Calculation Worksheets & Governed Overrides"

GOV_REQUIRED = (
    MASTHEAD,
    "Department of the Treasury",
    "Filing Status",
    "Married filing jointly",
    "Total amount from Form(s) W-2, box 1",
    "This is your adjusted gross income",
    "This is your taxable income",
    "This is the amount you owe",
    "Estimated tax penalty",
)


def _pattern(ctrl, method):
    try:
        return getattr(ctrl, method)()
    except Exception:
        return None


def _nodes(root, max_depth=40):
    out = []
    stack = [(root, 0)]
    while stack:
        ctrl, depth = stack.pop()
        try:
            out.append((ctrl, (ctrl.Name or "").strip()))
            if depth < max_depth:
                children = ctrl.GetChildren()
                stack.extend((child, depth + 1) for child in reversed(children))
        except Exception:
            continue
    return out


def _text(nodes):
    return "\n".join(name for _, name in nodes if name)


def missing_markers(text, required):
    low = text.lower()
    return [marker for marker in required if marker.lower() not in low]


def _find(nodes, text, types=None, exact=True):
    matches = []
    for order, (ctrl, name) in enumerate(nodes):
        if types and ctrl.ControlTypeName not in types:
            continue
        ok = name == text if exact else text.lower() in name.lower()
        if ok and ctrl.ControlTypeName != "EditControl":
            r = ctrl.BoundingRectangle
            # Prefer the smallest element containing the label, not an enclosing section.
            area = max(0, r.width()) * max(0, r.height())
            matches.append(((len(name), area == 0, area, order), ctrl))
    return min(matches, key=lambda item: item[0])[1] if matches else None


def _same(a, b):
    try:
        return list(a.GetRuntimeId()) == list(b.GetRuntimeId())
    except Exception:
        return False


def _scroll_ancestors(target, doc):
    """Return vertical scroll containers, nearest first, up to the module document."""
    out = []
    ctrl = target
    for _ in range(45):
        try:
            ctrl = ctrl.GetParentControl()
        except Exception:
            break
        if ctrl is None:
            break
        pat = _pattern(ctrl, "GetScrollPattern")
        try:
            if pat is not None and pat.VerticallyScrollable:
                out.append(ctrl)
        except Exception:
            pass
        if _same(ctrl, doc) or ctrl.ControlTypeName == "DocumentControl":
            break
    return out


def _scroll_by(container, delta):
    pat = _pattern(container, "GetScrollPattern")
    if pat is None:
        return False
    if abs(delta) < 3:
        return True
    height = container.BoundingRectangle.height()
    view = pat.VerticalViewSize
    current = pat.VerticalScrollPercent
    if height <= 0 or not (0 < view < 100) or current < 0:
        return False
    travel = height * (100.0 / view - 1.0)
    target = max(0.0, min(100.0, current + delta * 100.0 / travel))
    pat.SetScrollPercent(-1, target)
    time.sleep(0.3)
    return True


def _reset_horizontal(doc):
    pat = _pattern(doc, "GetScrollPattern")
    try:
        if pat is not None and pat.HorizontallyScrollable:
            pat.SetScrollPercent(0, -1)
            time.sleep(0.2)
    except Exception:
        pass


def _content_top(doc, nodes):
    top = doc.BoundingRectangle.top
    bottoms = []
    for ctrl, name in nodes:
        if name == "Paper-Light" and ctrl.ControlTypeName == "ButtonControl":
            r = ctrl.BoundingRectangle
            if top <= r.bottom <= top + 160:
                bottoms.append(r.bottom)
    return (max(bottoms) + 10) if bottoms else top + 98


def _visible(ctrl, doc, top=None):
    try:
        r = ctrl.BoundingRectangle
        d = doc.BoundingRectangle
        upper = d.top if top is None else top
        if r.width() <= 0 or r.height() <= 0 or ctrl.IsOffscreen:
            return False
        cy = (r.top + r.bottom) // 2
        cx = (r.left + r.right) // 2
        return d.left <= cx <= d.right and upper <= cy < d.bottom - 4
    except Exception:
        return False


def _align(container, moving, desired_top):
    for _ in range(4):
        before = moving.BoundingRectangle.top
        delta = before - desired_top
        if abs(delta) <= 10:
            return
        if not _scroll_by(container, delta):
            return
        if abs(moving.BoundingRectangle.top - before) < 2:
            return


def _wheel_into_view(target, doc, auto, top):
    """Fallback for accessibility providers that do not expose scroll patterns."""
    d = doc.BoundingRectangle
    for _ in range(24):
        r = target.BoundingRectangle
        delta = r.top - top
        if abs(delta) <= 55:
            return
        # The right-hand margin of the module avoids scrolling inside the form itself
        # when possible; use the center only as needed.
        x = d.right - 24
        y = (top + d.bottom) // 2
        os_move(x, y)
        if delta > 0:
            auto.WheelDown(1)
        else:
            auto.WheelUp(1)
        time.sleep(0.15)


def os_move(x, y):
    import ctypes
    ctypes.windll.user32.SetCursorPos(int(x), int(y))


def _show(doc, label, auto, exact=True, start_of_form=False):
    nodes = _nodes(doc)
    target = _find(nodes, label, exact=exact)
    if target is None:
        raise RuntimeError(f"Tax Prep content not found: {label}")
    top = _content_top(doc, nodes)
    containers = _scroll_ancestors(target, doc)
    inner = None
    outer = None
    for container in containers:
        if _same(container, doc) or container.ControlTypeName == "DocumentControl":
            outer = container
        elif inner is None:
            inner = container
        else:
            outer = container

    if inner is not None:
        if start_of_form:
            pat = _pattern(inner, "GetScrollPattern")
            pat.SetScrollPercent(-1, 0)
            time.sleep(0.3)
        else:
            _align(inner, target, inner.BoundingRectangle.top + 22)
    if outer is not None:
        if inner is not None:
            _align(outer, inner, top)
        else:
            _align(outer, target, top + 16)
    _reset_horizontal(doc)

    if not _visible(target, doc, top - 12):
        # Scroll the enclosing element or the target itself through UI Automation.
        node = target
        for _ in range(4):
            pat = _pattern(node, "GetScrollItemPattern")
            if pat is not None:
                pat.ScrollIntoView()
                time.sleep(0.3)
            if _visible(target, doc, top - 12):
                break
            node = node.GetParentControl()
            if node is None:
                break

    if not _visible(target, doc, top - 12):
        _wheel_into_view(target, doc, auto, top + 30)
    time.sleep(0.3)
    return target


def _wait(doc, required, timeout=6):
    deadline = time.time() + timeout
    while True:
        nodes = _nodes(doc)
        missing = missing_markers(_text(nodes), required)
        if not missing or time.time() >= deadline:
            return nodes, missing
        time.sleep(0.5)


def _open(doc, tab, required, ctx):
    ctx["foreground"](ctx["win"])
    button = _find(_nodes(doc), tab, types={"ButtonControl", "TabItemControl"})
    if button is None:
        raise RuntimeError(f"Tax Prep tab not found: {tab}")

    # Bring the whole tab inside the iframe. The previous harness clicked its raw
    # coordinates even when the tab was below the visible area or off to the right.
    pat = _pattern(button, "GetScrollItemPattern")
    if pat is not None:
        pat.ScrollIntoView()
        time.sleep(0.25)
    r = button.BoundingRectangle
    d = doc.BoundingRectangle
    top = _content_top(doc, _nodes(doc))
    fully_inside = (
        r.width() >= 8 and r.height() >= 8
        and r.left >= d.left and r.right <= d.right - 12
        and r.top >= top and r.bottom <= d.bottom - 16
    )
    method = "mouse"
    if fully_inside and not button.IsOffscreen:
        button.Click(simulateMove=True)
        time.sleep(0.8)
    else:
        method = "invoke"
    nodes, missing = _wait(doc, required, timeout=1.5 if method == "mouse" else 0)
    if missing:
        button = _find(_nodes(doc), tab, types={"ButtonControl", "TabItemControl"})
        if button is None:
            raise RuntimeError(f"Tax Prep tab disappeared: {tab}")
        invoke = _pattern(button, "GetInvokePattern")
        if invoke is None:
            raise RuntimeError(f"Tax Prep tab cannot be activated: {tab}")
        invoke.Invoke()
        method = "invoke" if method == "invoke" else "mouse, then invoke"
        nodes, missing = _wait(doc, required, timeout=8)
    if missing:
        raise RuntimeError(f"{tab} did not render; missing: {', '.join(missing)}; activation={method}")
    ctx["clicked"].append(tab)
    print(f"[TAX PREP] Opened {tab} via {method}", flush=True)
    return nodes


def _alignment(doc):
    """Check that visible current-year amount boxes in the main columns share a right edge."""
    nodes = _nodes(doc)
    amounts = []
    money = re.compile(r"^-?\$[0-9][0-9,]*\.[0-9]{2}$")
    for ctrl, name in nodes:
        if money.match(name):
            r = ctrl.BoundingRectangle
            if r.width() >= 6 and r.height() > 0:
                if "1" in name or "$" in name:
                    amounts.append((name, r.left, r.right, r.top, r.bottom))
    return amounts


def _capture(doc, label, filename, ctx, exact=True, start_of_form=False):
    target = _show(doc, label, ctx["auto"], exact=exact, start_of_form=start_of_form)
    top = _content_top(doc, _nodes(doc))
    ctx["foreground"](ctx["win"])
    d = doc.BoundingRectangle
    os_move(d.right - 28, d.bottom - 20)
    time.sleep(0.25)
    ctx["shot"](filename)
    visible = _visible(target, doc, top - 12)
    r = target.BoundingRectangle
    ctx["evidence"][filename] = {
        "target": label,
        "visible": visible,
        "rect": [r.left, r.top, r.right, r.bottom],
        "iframe": [d.left, d.top, d.right, d.bottom],
    }
    if not visible:
        raise RuntimeError(f"{label!r} is not visible in {filename}: {ctx['evidence'][filename]}")
    return target


def _dump(doc, out_dir, name):
    try:
        rows = []
        for ctrl, text in _nodes(doc):
            r = ctrl.BoundingRectangle
            pat = _pattern(ctrl, "GetScrollPattern")
            rows.append({
                "type": ctrl.ControlTypeName,
                "name": text[:240],
                "rect": [r.left, r.top, r.right, r.bottom],
                "scrollable": bool(pat is not None and pat.VerticallyScrollable),
            })
        (out_dir / name).write_text(json.dumps(rows, indent=1), encoding="utf-8")
    except Exception as exc:
        print(f"[TAX PREP] Could not write diagnostic tree: {exc}", flush=True)


def _amounts_aligned(doc):
    """Main-column dollar fields should end at the same x coordinate."""
    from collections import Counter
    amounts = _alignment(doc)
    comma = [a for a in amounts if "," in a[0]]
    # Both prior-year and current-year columns expose currency. Paired rows use
    # narrower columns, so require a substantial group of full-width main rows.
    groups = Counter(round(a[2] / 2) * 2 for a in amounts)
    if not comma or not groups:
        return False, f"No comma-formatted currency fields found ({len(amounts)} amounts)"
    # Select the rightmost frequent edge, ignoring stray single values.
    frequent = [edge for edge in groups if sum(c for e, c in groups.items() if abs(e - edge) <= 2) >= 5]
    if not frequent:
        return False, f"Currency fields have no consistent right edge: {dict(groups)}"
    main_edge = max(frequent)
    count = sum(c for e, c in groups.items() if abs(e - main_edge) <= 2)
    return True, f"{count} currency elements share the right edge near x={main_edge}; {len(comma)} comma-formatted values"


def _sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def verify_tax_prep_views(win, doc, prefix, auto, shot, check, foreground, clicked, shots_dir, out_dir, summary):
    evidence = {}
    summary["taxPrepViews"] = evidence
    ctx = {
        "win": win, "auto": auto, "shot": shot, "foreground": foreground,
        "clicked": clicked, "evidence": evidence,
    }
    nodes = _nodes(doc)
    dismiss = _find(nodes, "Dismiss", types={"ButtonControl"})
    if dismiss is not None:
        invoke = _pattern(dismiss, "GetInvokePattern")
        if invoke is not None:
            invoke.Invoke()
            time.sleep(0.3)

    gov_file = f"{prefix}-1040.png"
    ws_file = f"{prefix}-worksheets.png"
    try:
        _open(doc, GOV_TAB, GOV_REQUIRED, ctx)
        _dump(doc, out_dir, "tax-prep-1040-uia.json")
        failures = []
        captures = [
            (MASTHEAD, gov_file, True, True),
            ("Filing Status", f"{prefix}-1040-filing-status.png", True, False),
            ("Total amount from Form(s) W-2, box 1 (see instructions)", f"{prefix}-1040-lines.png", True, False),
            ("This is your taxable income", f"{prefix}-1040-page2.png", False, False),
            ("Estimated tax penalty (see instructions)", f"{prefix}-1040-end.png", True, False),
        ]
        for label, filename, exact, first in captures:
            try:
                _capture(doc, label, filename, ctx, exact=exact, start_of_form=first)
            except Exception as exc:
                failures.append(f"{filename}: {exc}")
        aligned, detail = _amounts_aligned(doc)
        if not aligned:
            failures.append(detail)
        check(
            "mod_tax_prep_gov_form_1040",
            not failures,
            "; ".join(failures) if failures else f"IRS Form 1040 masthead, filing status, and lines 1a-38 visible across five captures. {detail}",
        )
    except Exception as exc:
        shot(gov_file)
        _dump(doc, out_dir, "tax-prep-1040-uia.json")
        check("mod_tax_prep_gov_form_1040", False, f"Failed opening Government Form: {exc}")

    try:
        _open(doc, WS_TAB, (WS_HEADING, "Double-click any line to drill down"), ctx)
        time.sleep(0.5)
        _capture(doc, WS_HEADING, ws_file, ctx)
        nodes = _nodes(doc)
        if not missing_markers(_text(nodes), (MASTHEAD,)):
            raise RuntimeError("Government Form is still present in the worksheets view")
        paths = [shots_dir / f"{prefix}.png", shots_dir / gov_file, shots_dir / ws_file]
        if not all(p.exists() for p in paths):
            raise RuntimeError("One or more Tax Prep screenshots are missing")
        hashes = [_sha(p) for p in paths]
        if len(set(hashes)) != len(hashes):
            raise RuntimeError("Deadline board, Government Form, and worksheets screenshots are not distinct")
        check("mod_tax_prep_worksheets", True, "Glass-Box Calculation Worksheets visible; deadline board, Form 1040, and worksheets screenshots are distinct")
    except Exception as exc:
        if ws_file not in summary["screenshots"]:
            shot(ws_file)
        _dump(doc, out_dir, "tax-prep-worksheets-uia.json")
        check("mod_tax_prep_worksheets", False, f"Failed opening worksheets: {exc}")

    # Return to the top so the existing generic control walk starts from a predictable position.
    pat = _pattern(doc, "GetScrollPattern")
    try:
        if pat is not None and pat.VerticallyScrollable:
            pat.SetScrollPercent(0 if pat.HorizontallyScrollable else -1, 0)
    except Exception:
        pass
