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


if __name__ == "__main__":
    unittest.main()
