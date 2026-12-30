/**
 * Client-side CSP-safe event handlers for CPA Schedules & Job Costing panels.
 */
export { JS_PART_FORENSIC } from './client-app-forensic.ts';
export { JS_PART_PERIOD_CLOSE } from './client-app-period-close.ts';
export { JS_PART_CLOSE } from './client-app-close.ts';
const LINES: readonly string[] = [
  "  document.addEventListener('click', function (ev) {",
  "    var btn = ev.target && ev.target.closest ? ev.target.closest('[data-action]') : null;",
  "    if (!btn) return;",
  "    var act = btn.getAttribute('data-action');",
  "    if (act === 'run-schedule') {",
  "      var sel = document.getElementById('sov-schedule-kind');",
  "      var out = document.getElementById('sov-schedule-output');",
  "      var kind = sel ? sel.value : 're-tieout';",
  "      var samples = {",
  "        're-tieout': { priorReturnYear: 2025, currentYear: 2026, priorEndingReCents: 1000000, netIncomeCents: 250000, distributionsCents: 50000, currentEndingReCents: 1200000 },",
  "        'loan-amort': { loanName: 'Sample Note', principalCents: 1200000, annualRateBps: 600, termMonths: 12, startDate: '2026-01-01' },",
  "        'scorp-basis': { shareholderName: 'Owner', taxYear: 2026, beginningStockBasisCents: 500000, beginningDebtBasisCents: 0, incomeIncreasesCents: 200000, distributionsCents: 100000, nonDeductibleExpensesCents: 0, lossesAndDeductionsCents: 0 },",
  "        'cogs': { beginningInventoryCents: 500000, purchasesCents: 1000000, endingInventoryCents: 400000 }",
  "      };",
  "      postJson('/api/schedules/run', { kind: kind, params: samples[kind] || {} }).then(function (r) {",
  "        if (!out) return;",
  "        out.textContent = r.ok ? JSON.stringify(r.data.result, null, 2) : ((r.data && r.data.error) || 'Schedule error');",
  "      });",
  "    } else if (act === 'add-costing-job') {",
  "      var jid = document.getElementById('sov-costing-job-id');",
  "      var jname = document.getElementById('sov-costing-job-name');",
  "      var st = document.getElementById('sov-costing-status');",
  "      postJson('/api/costing/job', { jobId: jid ? jid.value : '', name: jname ? jname.value : '', laborBurdenBps: 2500 }).then(function (r) {",
  "        if (!st) return;",
  "        st.textContent = r.ok ? ('Saved job ' + r.data.job.jobId) : ((r.data && r.data.error) || 'Save failed');",
  "      });",
  "    }",
  "  });",
];

export const JS_PART_SCHEDULES_COSTING = LINES.join('\n');
