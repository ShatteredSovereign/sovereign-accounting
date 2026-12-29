"""Submit clearly marked synthetic feedback through the installed desktop UI."""
import json
import os
import re
import time
import uuid
from datetime import datetime, timezone

from workspace_fit_e2e import shell_document


TICKET = re.compile(r"Thank you\.\s*Ticket\s+(\S+)\s+was sent to support\.")


def _nodes(root):
    stack = [root]
    while stack:
        c = stack.pop()
        try:
            children = c.GetChildren()
        except Exception:
            children = []
        yield c
        stack.extend(reversed(children))


def drawer_fields(shell):
    """Find the title and description by their DOM IDs, with label fallback."""
    controls = []
    for c in _nodes(shell):
        try:
            if c.ControlTypeName in ("EditControl", "ButtonControl"):
                controls.append(c)
        except Exception:
            continue

    def name(c):
        return (c.Name or "").strip().casefold()

    result = {}
    for c in controls:
        aid = c.AutomationId or ""
        if aid in ("fb-title", "fb-body", "fb-email"):
            result[aid] = c
    for c in controls:
        if c.ControlTypeName != "EditControl":
            continue
        n = name(c)
        if n == "title":
            result.setdefault("fb-title", c)
        elif n == "what happened?":
            result.setdefault("fb-body", c)
        elif n == "your email (optional)":
            result.setdefault("fb-email", c)

    # WebView versions differ in whether they expose DOM IDs and associated labels.
    if any(k not in result for k in ("fb-title", "fb-body", "fb-email")):
        sends = [c for c in controls if c.ControlTypeName == "ButtonControl" and name(c) == "send"]
        if len(sends) == 1:
            send = sends[0].BoundingRectangle
            candidates = []
            for c in controls:
                if c.ControlTypeName != "EditControl":
                    continue
                r = c.BoundingRectangle
                if r.width() > 0 and r.height() > 0 and abs(r.left - send.left) <= 12 and r.top < send.top:
                    candidates.append(c)
            candidates.sort(key=lambda c: c.BoundingRectangle.top)
            if len(candidates) >= 3:
                for key, c in zip(("fb-title", "fb-body", "fb-email"), candidates[-3:]):
                    result.setdefault(key, c)
    return result


def send_button(shell, field):
    """Scope Send to the feedback drawer rather than the underlying workspace."""
    f = field.BoundingRectangle
    candidates = []
    for c in _nodes(shell):
        try:
            if c.ControlTypeName == "ButtonControl" and (c.Name or "").strip() == "Send":
                r = c.BoundingRectangle
                if r.top >= f.bottom - 2 and abs(r.left - f.left) <= 12:
                    candidates.append(c)
        except Exception:
            continue
    if not candidates:
        raise RuntimeError("Feedback Send button not found")
    return min(candidates, key=lambda c: c.BoundingRectangle.top)


def submit_feedback_reports(win, check, shot, click_btn, set_edit_value, collect_all_text, safe_click, out_dir, summary):
    run = os.environ.get("GITHUB_RUN_ID", "local") + "-" + os.environ.get("GITHUB_RUN_ATTEMPT", "1")
    nonce = uuid.uuid4().hex[:8]
    version = summary["version"]
    records = []
    summary["feedback"] = records

    def save():
        (out_dir / "feedback-submissions.json").write_text(json.dumps(records, indent=2), encoding="utf-8")

    save()
    for kind, label, prefix in (
        ("bug", "Bug Report", "13-bug-report"),
        ("feature", "Feature Request", "14-feature-request"),
    ):
        title = f"[E2E TEST] Sovereign Suite v{version} {label} - run {run} - {nonce}"
        description = (
            f"Automated installed-app delivery test for Sovereign Suite v{version}, {label}. "
            f"Run {run}, reference {nonce}. Synthetic test message; no action is required."
        )
        record = {"kind": kind, "title": title, "description": description, "ticketId": None}
        records.append(record)
        try:
            click_btn(win, label, exact=True)
            deadline = time.time() + 10
            fields = {}
            while time.time() < deadline:
                shell = shell_document(win)
                fields = drawer_fields(shell)
                if "fb-title" in fields and "fb-body" in fields:
                    break
                time.sleep(0.3)
            if "fb-title" not in fields or "fb-body" not in fields:
                details = []
                for c in _nodes(shell_document(win)):
                    try:
                        if c.ControlTypeName == "EditControl":
                            details.append({"name": c.Name, "id": c.AutomationId})
                    except Exception:
                        pass
                raise RuntimeError(f"{label} form fields not found; edit controls: {details}")

            for key, value in (("fb-title", title), ("fb-body", description)):
                set_edit_value(fields[key], value)
                actual = fields[key].GetValuePattern().Value
                if actual != value:
                    raise RuntimeError(f"{label} {key} did not retain the entered text")
            shot(prefix + "-drawer.png")
            button = send_button(shell_document(win), fields["fb-body"])
            record["submittedAt"] = datetime.now(timezone.utc).isoformat()
            save()
            if not safe_click(button):
                raise RuntimeError(f"Could not click {label} Send")

            # Never retry a live submission: a slow response could otherwise create duplicates.
            deadline = time.time() + 60
            while time.time() < deadline:
                text = collect_all_text(shell_document(win), max_depth=30)
                matches = TICKET.findall(text)
                previous = {r["ticketId"] for r in records if r is not record and r.get("ticketId")}
                fresh = [m for m in matches if m not in previous and m != "ISYS-FB"]
                if fresh:
                    record["ticketId"] = fresh[0]
                    record["confirmedAt"] = datetime.now(timezone.utc).isoformat()
                    break
                failure = next((line for line in text.splitlines()
                                if line.startswith("Support did not accept") or line.startswith("Could not reach support")), None)
                if failure:
                    raise RuntimeError(failure)
                time.sleep(0.75)
            shot(prefix + "-submitted.png")
            if not record["ticketId"]:
                raise RuntimeError(f"{label} did not display a support ticket within 60 seconds")
            check(f"wf4_{kind}_feedback_submitted", True, f"{label} submitted; ticket {record['ticketId']}")
        except Exception as exc:
            record["error"] = str(exc)
            shot(prefix + "-error.png")
            check(f"wf4_{kind}_feedback_submitted", False, f"{label}: {exc}")
            try:
                click_btn(shell_document(win), "Close", exact=True, timeout=1)
            except Exception:
                pass
        finally:
            save()
            print("[FEEDBACK] " + json.dumps(record), flush=True)
