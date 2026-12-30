#!/usr/bin/env python3
"""Finish checks: REQ-47/REQ-48 Payroll and REQ-53 Fixed Assets on installed 0.2.14.
Reuses the employee-setup / run-payroll automation-id approach from full-11-module-ui-e2e.py.
Fictional names only. No license keys."""
import os, re, sys, time, json, shutil, traceback
from pathlib import Path
import uiautomation as auto

os.environ["E2E_JOB_NAME"] = "finish-payroll-fa"
from real_ui_common import (
    DATA_DIR, FIXTURES_DIR, OUT_DIR, VideoRecorder, bring_app_front, click_any,
    click_ctrl, collect_visible_text, dismiss_overlays, find_ctrl,
    fresh_install_and_onboard_0212, iter_controls, open_module,
    pick_windows_file, record, save_summary, scroll_into_view, set_edit, shot,
    wait_module_ready,
)

DL = Path.home() / "Downloads"
FILES_DIR = OUT_DIR / "files"
FILES_DIR.mkdir(parents=True, exist_ok=True)
TEXT_DIR = OUT_DIR / "text"
TEXT_DIR.mkdir(parents=True, exist_ok=True)


def log(*a):
    print("[finish]", *a, flush=True)


def dump_text(win, name):
    t = collect_visible_text(win, 80000, max_depth=45)
    (TEXT_DIR / name).write_text(t, encoding="utf-8")
    return t


def dump_controls(win, name):
    rows = []
    for c in iter_controls(win, max_depth=45):
        try:
            if c.ControlTypeName in ("EditControl", "ComboBoxControl", "ButtonControl", "HyperlinkControl", "CheckBoxControl"):
                r = c.BoundingRectangle
                val = ""
                try:
                    val = c.GetValuePattern().Value
                except Exception:
                    pass
                rows.append(f"{c.ControlTypeName}\taid={c.AutomationId}\tname={c.Name!r}\tval={val!r}\trect=({r.left},{r.top},{r.right},{r.bottom})")
        except Exception:
            continue
    (TEXT_DIR / name).write_text("\n".join(rows), encoding="utf-8")



def rect_of(c):
    r = c.BoundingRectangle
    return r.left, r.top, r.right, r.bottom


def on_screen(c):
    l, t, r, b = rect_of(c)
    return r > l and b > t and t >= 130 and b <= 700


def bring_on_screen(c, tries=30):
    """Wheel-scroll the module pane until the control sits between y=130 and y=700 (click_ctrl clamps y to 705)."""
    for i in range(tries):
        try:
            l, t, r, b = rect_of(c)
        except Exception:
            return False
        if on_screen(c):
            return True
        auto.MoveTo(650, 450)
        if b > 700 or t >= 700:
            auto.WheelDown(2)
        else:
            auto.WheelUp(2)
        time.sleep(0.2)
    log("could not bring on screen", getattr(c, "Name", ""), rect_of(c))
    return False


def val_of(c):
    try:
        return c.GetValuePattern().Value
    except Exception:
        return None


def fill(c, value):
    ok = bring_on_screen(c)
    l, t, r, b = rect_of(c)
    if ok:
        auto.Click((l + r) // 2, (t + b) // 2)
        time.sleep(0.15)
    else:
        try:
            c.SetFocus()
        except Exception:
            pass
    auto.SendKeys("{Ctrl}a{Back}", waitTime=0.1)
    auto.SendKeys(value, waitTime=0.05, interval=0.01)
    time.sleep(0.2)
    got = val_of(c)
    if got != value:
        try:
            c.GetValuePattern().SetValue(value)
            time.sleep(0.2)
        except Exception as e:
            log("SetValue failed", e)
        got = val_of(c)
    log(f"fill {c.Name!r} want={value!r} got={got!r} onscreen={ok} rect={rect_of(c)}")
    return got


def press(c):
    ok = bring_on_screen(c)
    l, t, r, b = rect_of(c)
    if ok:
        auto.Click((l + r) // 2, (t + b) // 2)
    else:
        try:
            c.GetInvokePattern().Invoke()
        except Exception as e:
            log("invoke failed", e)
    time.sleep(0.8)
    log(f"press {c.Name!r} onscreen={ok}")


def by_name(root, name, ctype="EditControl", index=0):
    m = [c for c in iter_controls(root, max_depth=16) if c.ControlTypeName == ctype and (c.Name or "").strip() == name]
    if len(m) <= index:
        raise RuntimeError(f"{ctype} {name!r} not found ({len(m)})")
    return m[index]


def section(win, aid, timeout=12):
    return find_ctrl(win, automation_id=aid, timeout=timeout, max_depth=45)


def kids(sec, ctype):
    return [c for c in iter_controls(sec, max_depth=14) if c.ControlTypeName == ctype]


def select_combo_option(combo, option_sub):
    scroll_into_view(combo)
    try:
        vp = combo.GetValuePattern()
        if vp and option_sub.lower() in (vp.Value or "").lower():
            return True
    except Exception:
        pass
    for attempt in range(2):
        try:
            ep = combo.GetExpandCollapsePattern()
            if ep and attempt == 0:
                ep.Expand()
            else:
                click_ctrl(combo)
        except Exception:
            click_ctrl(combo)
        time.sleep(0.5)
        for root in (combo, auto.GetRootControl()):
            for c in iter_controls(root, max_depth=14):
                try:
                    if c.ControlTypeName == "ListItemControl" and option_sub.lower() in (c.Name or "").lower():
                        try:
                            c.GetSelectionItemPattern().Select()
                        except Exception:
                            click_ctrl(c)
                        time.sleep(0.4)
                        return True
                except Exception:
                    continue
    log("combo option not found", option_sub)
    return False


def wheel(n, down=True):
    auto.MoveTo(650, 450)
    for _ in range(n):
        if down:
            auto.WheelDown(4)
        else:
            auto.WheelUp(4)
        time.sleep(0.15)


def snapshot_files():
    roots = [DL, Path.home(), DATA_DIR, Path.home() / "Documents", Path.home() / "Desktop"]
    out = {}
    for rt in roots:
        if not rt.exists():
            continue
        try:
            it = rt.rglob("*") if rt != Path.home() else rt.glob("*")
            for p in it:
                try:
                    if p.is_file() and "EBWebView" not in str(p):
                        out[str(p)] = p.stat().st_mtime
                except Exception:
                    pass
        except Exception:
            pass
    return out


def save_dialog_handle(target: Path, timeout=4.0):
    deadline = time.time() + timeout
    while time.time() < deadline:
        for w in auto.GetRootControl().GetChildren():
            try:
                if (w.ClassName or "") == "#32770" and "save" in (w.Name or "").lower():
                    edit = w.EditControl(Name="File name:", searchDepth=12)
                    if edit.Exists(1, 0.2):
                        edit.GetValuePattern().SetValue(str(target))
                        time.sleep(0.3)
                        auto.SendKeys("{Enter}", waitTime=0.5)
                        return True
            except Exception:
                pass
        time.sleep(0.4)
    return False


def click_export(win, label, tag, before):
    try:
        link = find_ctrl(win, control_types=("HyperlinkControl",), exact_name=label, timeout=8, max_depth=45)
    except Exception as e:
        log("export link not found", label, e)
        return []
    bring_app_front(win)
    press(link)
    time.sleep(1.5)
    save_dialog_handle(DL / f"{tag}-saved")
    time.sleep(3.0)
    shot(f"x-{tag}-after-click.png")
    after = snapshot_files()
    new = [Path(p) for p, m in after.items() if p not in before or m > before[p]]
    copied = []
    for p in new:
        try:
            dst = FILES_DIR / f"{tag}__{p.name}"
            shutil.copy2(p, dst)
            copied.append(str(dst.name))
        except Exception as e:
            log("copy fail", p, e)
    before.update(after)
    log("export", label, "new files:", [str(p) for p in new])
    return copied


def payroll(win):
    open_module(win, "Sovereign Payroll", wait_sec=5.0)
    wait_module_ready(win, ["Save company setup", "Employee Setup"], timeout=35)
    dismiss_overlays(win)
    time.sleep(1)
    dismiss_overlays(win)
    shot("p-01-payroll-initial.png")
    dump_controls(win, "p-01-controls.tsv")

    # Company setup
    try:
        co = section(win, "company-setup")
        eds = kids(co, "EditControl")
        log("company edits", len(eds), [e.Name for e in eds])
        fill(by_name(co, "Legal name"), "Magnolia Timber Supply LLC")
        fill(by_name(co, "EIN"), "72-8419203")
        fill(by_name(co, "State"), "LA")
        # bank routing / account are edits after state
        fill(by_name(co, "Bank routing number"), "123456780")
        fill(by_name(co, "Bank account number"), "000123456789")
        press(by_name(co, "Save company setup", "ButtonControl"))
        time.sleep(2.5)
    except Exception as e:
        log("company setup error", e); traceback.print_exc()
    dismiss_overlays(win)
    dump_text(win, "p-02-after-company.txt")

    employees = [
        ("EMP-101", "Elena Vance", "111-11-1111", "78000", "900000001", "100000101"),
        ("EMP-102", "Marcus Fontenot", "222-22-2222", "52000", "900000002", "100000102"),
    ]
    for eid, name, ssn, rate, rtn, acct in employees:
        try:
            es = section(win, "employee-setup")
            eds = kids(es, "EditControl")
            combos = kids(es, "ComboBoxControl")
            log("employee edits", len(eds), [e.Name for e in eds], "combos", [c.Name for c in combos])
            fill(by_name(es, "Employee ID"), eid)
            fill(by_name(es, "Full name"), name)
            fill(by_name(es, "SSN"), ssn)
            fill(by_name(es, "Rate (annual salary or hourly dollars)"), rate)
            fill(by_name(es, "Work state"), "LA")
            fill(by_name(es, "Direct deposit routing"), rtn)
            fill(by_name(es, "Direct deposit account"), acct)
            shot(f"p-02b-employee-form-{eid}.png")
            press(by_name(es, "Save employee", "ButtonControl"))
            time.sleep(2.5)
            dismiss_overlays(win)
        except Exception as e:
            log("employee error", name, e); traceback.print_exc()
    try:
        es = section(win, "employee-setup")
        scroll_into_view(es)
    except Exception:
        pass
    shot("p-03-employees-saved.png")
    t = dump_text(win, "p-03-employees.txt")
    log("roster has Elena:", "Elena Vance" in t, "Marcus:", "Marcus Fontenot" in t)
    dump_controls(win, "p-03-controls.tsv")

    # Run payroll
    try:
        rs = section(win, "run-payroll")
        scroll_into_view(rs)
        eds = kids(rs, "EditControl")
        log("run edits", len(eds), [e.Name for e in eds])
        fill(by_name(rs, "Run ID"), "2026-01")
        fill(by_name(rs, "Period start"), "2026-01-01")
        fill(by_name(rs, "Period end"), "2026-01-14")
        fill(by_name(rs, "Pay date"), "2026-01-16")
        shot("p-04-run-fields.png")
        press(by_name(rs, "Preview gross-to-net", "ButtonControl"))
        time.sleep(3.0)
    except Exception as e:
        log("run error", e); traceback.print_exc()
    try:
        pv = section(win, "payroll-preview", timeout=6)
        scroll_into_view(pv)
    except Exception as e:
        log("preview section", e)
    shot("p-05-preview.png")
    dump_text(win, "p-05-preview.txt")
    try:
        press(find_ctrl(win, control_types=("ButtonControl",), exact_name="Post pay run", timeout=8, max_depth=45))
        time.sleep(3.0)
    except Exception as e:
        log("post error", e)
    wheel(20, down=False)
    shot("p-06-posted-top.png")
    dump_text(win, "p-06-posted.txt")
    try:
        pr = section(win, "payroll-runs", timeout=5)
        scroll_into_view(pr)
        shot("p-07-payroll-runs.png")
    except Exception as e:
        log("runs section", e)
    for aid, nm in (("tax-breakdown", "p-08-tax-breakdown"), ("filings-preview", "p-09-filings-preview")):
        try:
            s = section(win, aid, timeout=5)
            scroll_into_view(s)
            shot(nm + ".png")
            dump_text(win, nm + ".txt")
        except Exception as e:
            log(aid, e)

    try:
        pr = section(win, "payroll-runs", timeout=5)
        bring_on_screen(pr)
        wheel(1)
        shot("p-07b-run-detail-register.png")
        wheel(1)
        shot("p-07c-run-detail-register-2.png")
    except Exception as e:
        log("detail", e)

    # Exports
    before = snapshot_files()
    (TEXT_DIR / "files-before-exports.json").write_text(json.dumps(sorted(before), indent=1), encoding="utf-8")
    try:
        rs = section(win, "run-payroll")
        scroll_into_view(rs)
    except Exception:
        pass
    wheel(2)
    shot("p-10-export-links.png")
    dump_controls(win, "p-10-controls.tsv")
    results = {}
    for label, tag in (("NACHA", "nacha"), ("Form 941 Q1", "941q1"), ("W-2 / W-3", "w2"), ("EFW2 (SSA)", "efw2")):
        results[label] = click_export(win, label, tag, before)
        try:
            bring_app_front(win)
        except Exception:
            pass
    shot("p-11-after-exports.png")
    log("export results", results)
    (TEXT_DIR / "export-results.json").write_text(json.dumps(results, indent=1), encoding="utf-8")


def fixed_assets(win):
    open_module(win, "Sovereign Fixed Assets", wait_sec=5.0)
    wait_module_ready(win, ["Federal Tax (MACRS)", "Quick Add Fixed Asset"], timeout=35)
    dismiss_overlays(win)
    time.sleep(1)
    dismiss_overlays(win)
    shot("f-01-fa-initial.png")
    dump_controls(win, "f-01-controls.tsv")
    # Quick add
    try:
        reg = section(win, "asset-register")
        scroll_into_view(reg)
        eds = kids(reg, "EditControl")
        log("quick add edits", len(eds), [e.Name for e in eds])
        vals = ["FA-Q01", "Delivery Van", "2026-03-10", "20000.00"]
        for nm, v in zip(["Asset ID (e.g. FA-001)", "Asset Name", "YYYY-MM-DD", "Cost (e.g. 25000.00)", "Sec. 179 (e.g. 0)"], vals + ["0"]):
            fill(by_name(reg, nm), v)
        shot("f-02-quick-add-filled.png")
        press(by_name(reg, "Add Asset", "ButtonControl"))
        time.sleep(3.0)
    except Exception as e:
        log("quick add error", e); traceback.print_exc()
    wheel(20, down=False)
    shot("f-03-after-quick-add-top.png")
    dump_text(win, "f-03-after-quick-add.txt")
    try:
        s = section(win, "schedule", timeout=5)
        scroll_into_view(s)
        shot("f-04-schedule-after-quick-add.png")
    except Exception as e:
        log("schedule", e)

    # Spreadsheet import
    csvp = FIXTURES_DIR / "fixed-assets-import.csv"
    csvp.write_text(
        "name,placedInService,cost,assetClass,section179\n"
        "Shop Air Compressor,2026-04-02,10000.00,5-year,0.00\n",
        encoding="utf-8",
    )
    try:
        card = section(win, "csv-import")
        scroll_into_view(card)
        shot("f-05-import-card.png")
        fi = find_ctrl(card, automation_id="csv-file", timeout=5)
        press(fi)
        time.sleep(1.0)
        try:
            pick_windows_file(csvp)
        except Exception as e:
            log("picker", e)
            shot("f-05b-picker-missing.png")
            for w in auto.GetRootControl().GetChildren():
                log("top window", repr(w.Name), repr(w.ClassName))
        time.sleep(1.0)
        shot("f-06-import-file-chosen.png")
        dump_controls(win, "f-06-controls.tsv")
        btns = [c for c in iter_controls(card, max_depth=12) if c.ControlTypeName == "ButtonControl" and (c.Name or "").strip().lower() == "import spreadsheet"]
        log("import buttons", [b.Name for b in btns])
        if btns:
            press(btns[0])
        time.sleep(3.5)
        try:
            st = find_ctrl(win, automation_id="csv-import-status", timeout=3)
            log("import status:", st.Name)
        except Exception as e:
            log("import status not found", e)
    except Exception as e:
        log("import error", e); traceback.print_exc()
    shot("f-07-after-import.png")
    wheel(20, down=False)
    shot("f-08-after-import-top.png")
    dump_text(win, "f-08-after-import.txt")
    for aid, nm in (("schedule", "f-09-schedule-after-import"), ("forms", "f-10-forms-after-import"), ("asset-register", "f-11-register-after-import")):
        try:
            s = section(win, aid, timeout=5)
            scroll_into_view(s)
            shot(nm + ".png")
        except Exception as e:
            log(aid, e)
    dump_controls(win, "f-11-controls.tsv")
    try:
        s_ = section(win, "schedule", timeout=5)
        bring_on_screen(s_)
        shot("f-12-schedule-detail.png")
        wheel(1)
        shot("f-13-schedule-detail-2.png")
    except Exception as e:
        log("schedule detail", e)


def main():
    win, _exe, _info = fresh_install_and_onboard_0212(firm_name="Pelican Bayou CPAs LLP")
    v = VideoRecorder("finish-payroll-fa.mp4")
    v.start()
    try:
        try:
            payroll(win)
        except Exception as e:
            log("payroll fatal", e); traceback.print_exc()
        try:
            fixed_assets(win)
        except Exception as e:
            log("fa fatal", e); traceback.print_exc()
    finally:
        v.stop()
    record("FINISH", "payroll_fa_finish_script_completed", True, "see frames/text/files")
    save_summary()


if __name__ == "__main__":
    main()
