/**
 * CSP-safe client handlers for the Forensic GL Cleanup & PBC card.
 */
const LINES: readonly string[] = [
  "  function forensicText(id, text) { var el = document.getElementById(id); if (el) el.textContent = text; }",
  "  function renderForensicReport(report) {",
  "    var findings = (report.findings || []).filter(function (f) { return f.kind !== 'yoy_variance' && f.kind !== 'txn_outlier'; }).map(function (f) { return f.kind + ' ' + f.account + ' ' + f.summary; }).join('\\n');",
  "    var yoy = (report.yoyFindings || []).map(function (f) { return f.kind + ' ' + f.account + ' ' + f.summary; }).join('\\n');",
  "    var pbc = (report.pbcQuestions || []).map(function (q) { return q.question; }).join('\\n');",
  "    var rounding = (report.rounding || []).map(function (r) { return r.tag + ' ' + (r.auditNote || ''); }).join('\\n');",
  "    forensicText('sov-forensic-findings', findings || 'No findings.');",
  "    forensicText('sov-forensic-yoy', yoy || 'No YoY variances.');",
  "    forensicText('sov-forensic-pbc', pbc || 'No PBC questions.');",
  "    forensicText('sov-forensic-rounding', rounding || 'No rounding checks.');",
  "    forensicText('sov-forensic-status', 'Found ' + String(report.findingCount || 0) + ' finding(s). AJEs remain PROPOSED until sign-off.');",
  "  }",
  "  function forensicYear() {",
  "    var card = document.querySelector('[data-testid=\"forensic-cleanup-card\"]');",
  "    return card && card.getAttribute('data-year') ? card.getAttribute('data-year') : '2026';",
  "  }",
  "  document.addEventListener('click', function (ev) {",
  "    var btn = ev.target && ev.target.closest ? ev.target.closest('[data-action]') : null;",
  "    if (!btn) return;",
  "    var act = btn.getAttribute('data-action');",
  "    if (act === 'forensic-scan') {",
  "      sendReq('GET', '/api/forensic/scan?year=' + encodeURIComponent(forensicYear())).then(function (r) {",
  "        if (!r.ok) { forensicText('sov-forensic-status', (r.data && r.data.error) || 'Forensic scan failed'); return; }",
  "        renderForensicReport(r.data.report || {});",
  "      });",
  "    } else if (act === 'forensic-draft-ajes') {",
  "      postJson('/api/forensic/draft-ajes?year=' + encodeURIComponent(forensicYear()), {}).then(function (r) {",
  "        if (!r.ok) { forensicText('sov-forensic-status', (r.data && r.data.error) || 'Draft failed'); return; }",
  "        var staged = Number(r.data.staged || 0);",
  "        forensicText('sov-forensic-status', staged === 0 ? 'No new AJEs; matching PROPOSED entries are already in the Review Queue. Nothing posted.' : ('Staged ' + String(staged) + ' PROPOSED AJE(s) in the Review Queue. Nothing posted.'));",
  "      });",
  "    }",
  "  });",
];

/** Client JS fragment for Forensic GL Cleanup buttons. */
export const JS_PART_FORENSIC = LINES.join('\n');
