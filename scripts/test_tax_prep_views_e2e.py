import itertools
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

import tax_prep_views_e2e as views

IDS = itertools.count(1)
DEADLINE = ["Busy-Season Deadline Board", "1040 filing deadline", "Filing status reminder", "Wages"]


class Node:
    def __init__(self, name="", kind="TextControl", y=0, parent=None, x=350, width=300, height=20, content=None):
        self.id = next(IDS)
        self.Name = name
        self.ControlTypeName = kind
        self.y = y
        self.x = x
        self.width = width
        self.height = height
        self.parent = parent
        self.children = []
        self.content = content
        self.offset = 0
        self.activated = None
        if parent is not None:
            parent.children.append(self)

    @property
    def BoundingRectangle(self):
        top = self.y
        if self.parent is not None:
            top += self.parent.BoundingRectangle.top - self.parent.offset
        return SimpleNamespace(
            left=self.x, right=self.x + self.width, top=top, bottom=top + self.height,
            width=lambda: self.width, height=lambda: self.height,
        )

    @property
    def IsOffscreen(self):
        r = self.BoundingRectangle
        return r.bottom < 170 or r.top > 655

    def GetChildren(self):
        return self.children

    def GetParentControl(self):
        return self.parent

    def GetRuntimeId(self):
        return [self.id]

    def GetScrollPattern(self):
        return self if self.content else None

    def GetScrollItemPattern(self):
        return None

    @property
    def VerticallyScrollable(self):
        return bool(self.content)

    HorizontallyScrollable = False

    @property
    def VerticalViewSize(self):
        return 100.0 * self.height / self.content

    @property
    def VerticalScrollPercent(self):
        return 100.0 * self.offset / (self.content - self.height)

    def SetScrollPercent(self, horizontal, vertical):
        if vertical >= 0:
            self.offset = vertical / 100.0 * (self.content - self.height)

    def GetInvokePattern(self):
        return SimpleNamespace(Invoke=self.activated) if self.activated else None

    def Click(self, simulateMove=True):
        # Reproduce the original failure: a coordinate click does not change the view.
        self.missed = True


class TaxPrepViewsTest(unittest.TestCase):
    def run_views(self, broken=False):
        doc = Node(kind="DocumentControl", x=320, y=170, width=646, height=485, content=1800)

        def show(view):
            doc.children = []
            Node("Paper-Light", "ButtonControl", y=50, parent=doc)
            Node(views.GOV_TAB, "ButtonControl", x=1100, y=460, width=190, parent=doc).activated = lambda: show("gov")
            Node(views.WS_TAB, "ButtonControl", x=1100, y=490, width=220, parent=doc).activated = lambda: show("ws")
            if broken or view == "deadline":
                for text in DEADLINE:
                    Node(text, parent=doc, y=520)
            elif view == "gov":
                doc.content = 1800
                pane = Node(kind="GroupControl", x=350, y=850, width=580, height=417, content=2768, parent=doc)
                for i, text in enumerate(views.GOV_REQUIRED):
                    Node(text, parent=pane, y=30 + i * 300, x=380, width=500)
                Node("Total amount from Form(s) W-2, box 1 (see instructions)", parent=pane, y=950, width=400)
                Node("Estimated tax penalty (see instructions)", parent=pane, y=2500, width=400)
                for i in range(8):
                    Node("$" + str(i + 1) + ",000.00", parent=pane, x=800, width=100, y=1000 + i * 30)
            else:
                doc.content = 1200
                Node(views.WS_HEADING, parent=doc, y=450, width=500)
                Node("Double-click any line to drill down", parent=doc, y=480)

        show("deadline")
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            summary = {"screenshots": [], "checks": {}}

            def shot(name):
                names = [text for _, text in views._nodes(doc)]
                (root / name).write_text(str(names) + str(doc.offset) + str([c.offset for c in doc.children]), encoding="utf-8")
                summary["screenshots"].append(name)

            def check(name, ok, detail):
                summary["checks"][name] = (ok, detail)

            (root / "mod-02-tax-prep.png").write_text("initial deadline board", encoding="utf-8")
            auto = SimpleNamespace(WheelDown=lambda n: None, WheelUp=lambda n: None)
            with patch.object(views.time, "sleep"), patch.object(views, "os_move"):
                views.verify_tax_prep_views(None, doc, "mod-02-tax-prep", auto, shot, check, lambda w: None, [], root, root, summary)
            return summary

    def test_deadline_board_does_not_satisfy_government_form(self):
        self.assertTrue(views.missing_markers("\n".join(DEADLINE), views.GOV_REQUIRED))

    def test_opens_offscreen_tabs_and_captures_both_views(self):
        summary = self.run_views()
        self.assertEqual(set(summary["checks"]), {"mod_tax_prep_gov_form_1040", "mod_tax_prep_worksheets"})
        for name, (ok, detail) in summary["checks"].items():
            self.assertTrue(ok, f"{name}: {detail}")
        self.assertEqual(len(summary["screenshots"]), 6)
        self.assertTrue(all(item["visible"] for item in summary["taxPrepViews"].values()))

    def test_fails_when_tabs_leave_deadline_board_open(self):
        with patch.object(views, "_wait", side_effect=lambda doc, required, timeout=6: (
            views._nodes(doc), views.missing_markers(views._text(views._nodes(doc)), required)
        )):
            summary = self.run_views(broken=True)
        self.assertFalse(summary["checks"]["mod_tax_prep_gov_form_1040"][0])
        self.assertFalse(summary["checks"]["mod_tax_prep_worksheets"][0])



class FormWheelScrollingTest(unittest.TestCase):
    def test_scrolls_inner_form_when_pane_has_no_accessibility_scroll_pattern(self):
        doc = Node(kind="DocumentControl", x=320, y=170, width=646, height=485, content=1800)
        pane = Node(kind="GroupControl", x=357, y=280, width=565, height=360, content=2800, parent=doc)
        doc.offset = 10
        content = Node(kind="GroupControl", x=369, y=16, width=526, height=2978, parent=pane)
        mast = Node(views.MASTHEAD, y=50, parent=content, x=400)
        status = Node("Filing Status", y=380, parent=content, x=400)
        end = Node("Estimated tax penalty (see instructions)", y=2700, parent=content, x=400)
        pane.GetScrollPattern = lambda: None
        self.assertTrue(views._same(views._form_pane(end, doc), pane))

        def wheel(x, y, notches):
            pane.offset = max(0, min(2800, pane.offset + notches * 100))

        with patch.object(views.time, "sleep"), patch.object(views, "_wheel", side_effect=wheel):
            for target in (status, end):
                label = target.Name
                shown = views._show(doc, label, SimpleNamespace())
                self.assertTrue(views._same(shown, target))
                self.assertGreaterEqual(target.BoundingRectangle.top, pane.BoundingRectangle.top)
                self.assertLessEqual(target.BoundingRectangle.bottom, pane.BoundingRectangle.bottom)
                self.assertLessEqual(abs(pane.BoundingRectangle.top - views._content_top(doc, views._nodes(doc))), 10)
            views._show(doc, views.MASTHEAD, SimpleNamespace(), start_of_form=True)
            self.assertEqual(pane.offset, 0)
            self.assertGreater(mast.BoundingRectangle.top, pane.BoundingRectangle.top)


class TaxPrepWindowSizesTest(unittest.TestCase):
    def run_sizes(self, allow_open=True):
        import tax_prep_sizes_e2e as sizes
        from contextlib import ExitStack

        state = {"doc": None, "client": (1024, 768)}
        doc = Node(kind="DocumentControl", x=320, y=170, width=646, height=485)
        window_rect = SimpleNamespace(left=0, top=0, right=1416, bottom=939)
        win = SimpleNamespace(NativeWindowHandle=1, BoundingRectangle=window_rect)

        def click(root, label):
            self.assertEqual(label, "Sovereign Tax Prep")
            state["doc"] = None  # The desktop shell unloads the module on every sidebar click.

        def safe_click(ctrl):
            if allow_open:
                state["doc"] = doc
            return allow_open

        def resize(u, hwnd, width, height):
            state["client"] = (width, height)
            return width, height

        def capture(u, hwnd):
            from PIL import Image
            image = Image.new("RGB", state["client"])
            image.putpixel((0, 0), (1, 0, 0) if state.get("view") == "worksheets" else (0, 0, 0))
            return image, "screen"

        def open_view(document, tab, required, ctx):
            self.assertIs(document, doc)
            state["view"] = "worksheets" if tab == views.WS_TAB else "form"

        with tempfile.TemporaryDirectory() as tmp, ExitStack() as stack:
            root = Path(tmp)
            summary = {"screenshots": [], "checks": {}}

            def check(name, ok, detail):
                summary["checks"][name] = (ok, detail)

            api = SimpleNamespace(GetSystemMetrics=lambda i: (1680, 1050)[i], ShowWindow=lambda *args: None)
            for obj, name, kwargs in [
                (sizes, "_api", {"return_value": api}),
                (sizes, "_expand_display", {"return_value": (False, [])}),
                (sizes, "_resize", {"side_effect": resize}),
                (sizes, "_client", {"side_effect": lambda *args: state["client"]}),
                (sizes, "_capture_window", {"side_effect": capture}),
                (sizes, "check_form_columns", {"return_value": {}}),
                (sizes, "check_workspace_fit", {"return_value": {}}),
                (sizes, "check_worksheet_columns", {"return_value": {}}),
                (views, "_open", {"side_effect": open_view}),
                (views, "_show", {"return_value": Node(y=350)}),
                (views, "os_move", {}),
                (sizes.time, "sleep", {}),
            ]:
                stack.enter_context(patch.object(obj, name, **kwargs))
            sizes.verify_tax_prep_sizes(
                win, SimpleNamespace(), check, lambda w: None, click,
                lambda w, timeout: state["doc"], root, summary,
                lambda *args, **kwargs: object(), safe_click,
            )
            return summary

    def test_captures_both_window_sizes_after_opening_workspace_once(self):
        summary = self.run_sizes()
        self.assertEqual(len(summary["checks"]), 3)
        for name, (ok, detail) in summary["checks"].items():
            self.assertTrue(ok, f"{name}: {detail}")
        self.assertEqual(len(summary["screenshots"]), 12)
        for size, expected in (("default", [1400, 900]), ("minimum", [1100, 720]), ("runner", [1024, 768])):
            self.assertEqual(summary["taxPrepWindowSizes"][size]["client"], expected)

    def test_fails_both_window_sizes_when_workspace_cannot_open(self):
        summary = self.run_sizes(allow_open=False)
        self.assertEqual(len(summary["checks"]), 3)
        for ok, detail in summary["checks"].values():
            self.assertFalse(ok)
            self.assertIn("Could not activate Open module workspace", detail)
        self.assertEqual(summary["screenshots"], [])


class FormColumnAlignmentTest(unittest.TestCase):
    def check(self, shift=0, overlap=False):
        import tax_prep_sizes_e2e as sizes

        doc = Node(kind="DocumentControl", x=0, y=0, width=1200, height=700)
        pane = Node(kind="GroupControl", parent=doc, x=0, y=0, width=1200, height=400)
        content = Node(kind="GroupControl", parent=pane, x=0, y=0, width=1200, height=4000)
        Node(views.MASTHEAD, parent=content, x=20, y=0)
        lines = ["1a"] + [str(i) for i in range(2, 39)]
        # Additional lettered lines make the minimum coverage threshold reachable.
        lines[1:1] = [f"1{c}" for c in "bcdefghijklmnop"]
        for i, line in enumerate(lines):
            y = 30 + i * 30
            offset = shift if line == "20" else 0
            Node(line, parent=content, x=20, y=y, width=25)
            Node("Description", parent=content, x=60, y=y, width=940 if overlap and line == "20" else 500)
            Node("—", parent=content, x=990 + offset, y=y, width=10)
            box = Node("", "GroupControl", parent=content, x=1010, y=y, width=105)
            Node("$10.00", parent=box, x=1060, y=y, width=50)
        return sizes.check_form_columns(doc)

    def test_accepts_aligned_columns_in_flattened_accessibility_tree(self):
        result = self.check()
        self.assertGreaterEqual(result["rows"], 50)
        self.assertEqual(result["tracks"]["main current-year"]["edges"], [1010, 1115])

    def test_rejects_shifted_and_overlapping_fields(self):
        import tax_prep_sizes_e2e as sizes
        with self.assertRaisesRegex(RuntimeError, "prior-year text"):
            self.check(shift=-12)
        with self.assertRaisesRegex(RuntimeError, "overlap"):
            self.check(overlap=True)
        with self.assertRaisesRegex(RuntimeError, "masthead"):
            sizes.check_form_columns(Node(kind="DocumentControl"))


    def test_workspace_must_fill_window_without_outer_scrolling(self):
        import workspace_fit_e2e as fit

        win = Node(kind="WindowControl", x=0, y=0, width=1024, height=730)
        Node(kind="DocumentControl", parent=win, x=0, y=30, width=1024, height=700)
        doc = Node(kind="DocumentControl", x=240, y=123, width=763, height=588)
        toggle = Node("Import options", kind="ButtonControl", x=850, y=65, width=120, height=30)
        find = lambda *args, **kwargs: toggle
        result = fit.check_workspace_fit(win, doc, find)
        self.assertEqual(result["module"], [240, 123, 1003, 711])

        doc.y = 415
        doc.height = 510
        with self.assertRaisesRegex(RuntimeError, "outside the desktop shell"):
            fit.check_workspace_fit(win, doc, find)

    def _banner_fit(self, module_top=231, banner_height=70, with_banner=True, banner_in_module=False):
        import workspace_fit_e2e as fit

        win = Node(kind="WindowControl", x=0, y=0, width=1400, height=930)
        shell = Node(kind="DocumentControl", parent=win, x=0, y=30, width=1400, height=900)
        doc = Node(kind="DocumentControl", parent=shell, x=240, y=module_top - 30, width=1150, height=930 - module_top)
        if with_banner:
            parent = doc if banner_in_module else shell
            banner = Node(kind="GroupControl", parent=parent, x=290, y=50, width=1080, height=banner_height)
            row = Node(kind="GroupControl", parent=banner, x=300, y=38, width=380, height=30)
            Node("Download Sovereign-Suite-Setup-0.2.11.exe", kind="ButtonControl", parent=row, x=300, y=0, width=380, height=30)
        toggle = Node("Import options", kind="ButtonControl", x=1250, y=module_top - 62, width=120, height=30)
        return fit.check_workspace_fit(win, doc, lambda *args, **kwargs: toggle)

    def test_workspace_fit_accounts_for_visible_update_banner(self):
        result = self._banner_fit()
        self.assertEqual(result["module"][1], 231)

    def test_workspace_fit_still_rejects_low_module_without_banner(self):
        with self.assertRaisesRegex(RuntimeError, "too far below"):
            self._banner_fit(with_banner=False)

    def test_workspace_fit_ignores_update_controls_inside_module(self):
        with self.assertRaisesRegex(RuntimeError, "too far below"):
            self._banner_fit(banner_in_module=True)

    def test_workspace_fit_rejects_excessive_gap_despite_banner(self):
        with self.assertRaisesRegex(RuntimeError, "too far below"):
            self._banner_fit(module_top=400)

    def test_workspace_fit_rejects_oversized_update_banner(self):
        with self.assertRaisesRegex(RuntimeError, "too far below"):
            self._banner_fit(module_top=500, banner_height=350)

    def test_rejects_worksheet_header_cut_off_at_right_edge(self):
        import workspace_fit_e2e as fit

        doc = Node(kind="DocumentControl", x=0, y=0, width=650, height=500)
        names = ("Form / Line", "Description", "Computed", "Override", "Final Total", "Review")
        headers = [Node(name, parent=doc, x=10 + i * 100, y=100, width=90) for i, name in enumerate(names)]
        self.assertEqual(set(fit.check_worksheet_columns(doc)), set(names))
        headers[-1].x = 630
        with self.assertRaisesRegex(RuntimeError, "outside the module"):
            fit.check_worksheet_columns(doc)



class FeedbackSubmissionTests(unittest.TestCase):
    def run_flow(self, fail_kind=None, fallback=False):
        import json
        import feedback_e2e as feedback

        shell = Node(kind="DocumentControl", x=0, y=0, width=1024, height=720)
        win = Node(kind="WindowControl", x=0, y=0)
        # Mark the first child as the shell document.
        shell.parent = win
        win.children.append(shell)
        state = {"kind": None}
        submitted = []
        checks = {}
        fields = {}

        class Control(Node):
            def __init__(self, name, kind, y, ident="", x=660):
                super().__init__(name, kind, y=y, x=x, width=300, height=30)
                self.AutomationId = "" if fallback else ident
                self.value = ""

            def GetValuePattern(self):
                return SimpleNamespace(Value=self.value)

        underlying = Control("Other module field", "EditControl", 80, "other", x=200)
        open_kind = {"Bug Report": "bug", "Feature Request": "feature"}

        def click(root, label, exact=False, timeout=10):
            if label == "Close":
                shell.children = [underlying]
                return
            state["kind"] = open_kind[label]
            fields.clear()
            fields["title"] = Control("Title" if not fallback else "", "EditControl", 120, "fb-title")
            fields["body"] = Control("What happened?" if not fallback else "", "EditControl", 180, "fb-body")
            fields["email"] = Control("Your email (optional)" if not fallback else "", "EditControl", 240, "fb-email")
            shell.children = [underlying, *fields.values(), Control("Send", "ButtonControl", 300)]

        def set_value(ctrl, value):
            ctrl.value = value

        def send(ctrl):
            submitted.append((state["kind"], fields["title"].value, fields["body"].value))
            if state["kind"] == fail_kind:
                message = "Support did not accept the report (HTTP 503)."
            else:
                message = "Thank you. Ticket TICKET-" + state["kind"] + " was sent to support."
            shell.children = [underlying, Node(message, x=660, y=80)]
            return True

        def collect(root, max_depth=16):
            return "\n".join(c.Name for c in root.children)

        summary = {"version": "0.2.10"}
        with tempfile.TemporaryDirectory() as tmp:
            feedback.submit_feedback_reports(
                win, lambda name, ok, detail: checks.update({name: ok}), lambda name: None,
                click, set_value, collect, send, Path(tmp), summary,
            )
            saved = json.loads((Path(tmp) / "feedback-submissions.json").read_text())
        return submitted, checks, saved

    def test_submits_one_bug_and_one_feature_and_records_tickets(self):
        for fallback in (False, True):
            with self.subTest(fallback=fallback):
                submitted, checks, saved = self.run_flow(fallback=fallback)
                self.assertEqual([x[0] for x in submitted], ["bug", "feature"])
                self.assertNotEqual(submitted[0][1], submitted[1][1])
                self.assertEqual(checks, {"wf4_bug_feedback_submitted": True, "wf4_feature_feedback_submitted": True})
                self.assertEqual([x["ticketId"] for x in saved], ["TICKET-bug", "TICKET-feature"])

    def test_records_delivery_failure_without_resending(self):
        submitted, checks, saved = self.run_flow(fail_kind="bug")
        self.assertEqual([x[0] for x in submitted], ["bug", "feature"])
        self.assertFalse(checks["wf4_bug_feedback_submitted"])
        self.assertTrue(checks["wf4_feature_feedback_submitted"])
        self.assertIsNone(saved[0]["ticketId"])
        self.assertIn("HTTP 503", saved[0]["error"])


class SingleScrollHeaderTest(unittest.TestCase):
    def test_content_can_use_the_top_of_the_page_after_header_scrolls_away(self):
        doc = Node(kind="DocumentControl", x=242, y=0, width=760, height=580)
        header = Node("Paper-Light", "ButtonControl", y=200, parent=doc)
        header.y = -30
        nodes = views._nodes(doc)
        self.assertEqual(views._content_top(doc, nodes), 0)
        header.y = 10
        self.assertEqual(views._content_top(doc, views._nodes(doc)), 32)
        doc.children = []
        self.assertEqual(views._content_top(doc, views._nodes(doc)), 98)


if __name__ == "__main__":
    unittest.main()
