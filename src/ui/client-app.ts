/**
 * Offline, CSP-safe browser JavaScript served at `/assets/app.js` for `sa ui`.
 * Uses `XMLHttpRequest` (same-origin + `X-Sovereign-CSRF`) and strictly opt-in debug logging.
 */

import { JS_PART_MULTIBOOK_ASSURANCE } from './client-app-multibook.ts';
import { JS_PART_PAYROLL_MIGRATIONS } from './client-app-payroll-migrations.ts';
import { JS_PART_BYOK_PRINTER } from './client-app-byok-printer.ts';
import { JS_PART_ROUND5 } from './client-app-round5.ts';
import { JS_PART_ROUND6 } from './client-app-round6.ts';
import { JS_PART_ROUND7 } from './client-app-round7.ts';
import { JS_PART_ROUND3_HUB_LICENSE, JS_PART_ROUND8, JS_SUPPORT_INFO } from './client-app-round8.ts';
import { JS_PART_STORAGE_GRAPH } from './client-app-storage-graph.ts';
import { JS_PART_PLATFORM } from './client-app-platform.ts';
import { JS_PART_FORENSIC, JS_PART_PERIOD_CLOSE, JS_PART_SCHEDULES_COSTING } from './client-app-schedules.ts';

const JS_PART_1 = "(function () {\n  'use strict';\n  var csrfMeta = document.querySelector('meta[name=\"sov-csrf\"]');\n  var csrf = csrfMeta ? csrfMeta.getAttribute('content') || '' : '';\n  var debugEnabled = document.querySelector('meta[name=\"sov-debug\"]') !== null;\n  function sendReq(method, url, body) {\n    return new Promise(function (resolve) {\n      var xhr = new XMLHttpRequest();\n      xhr.open(method, url, true);\n      if (method !== 'GET') {\n        xhr.setRequestHeader('Content-Type', 'application/json');\n        xhr.setRequestHeader('X-Sovereign-CSRF', csrf);\n      }\n      xhr.onload = function () {\n        var parsed = {};\n        try { parsed = JSON.parse(xhr.responseText || '{}'); } catch (_e) { parsed = {}; }\n        resolve({ ok: xhr.status >= 200 && xhr.status < 300, status: xhr.status, data: parsed });\n      };\n      xhr.onerror = function () { resolve({ ok: false, status: 0, data: { error: 'Network error' } }); };\n      xhr.send(method === 'GET' ? null : JSON.stringify(body || {}));\n    });\n  }\n  function postJson(url, body) { return sendReq('POST', url, body); }\n  function logDebug(kind, data) {\n    if (!debugEnabled) return;\n    postJson('/api/debug-log', Object.assign({ kind: kind, path: window.location.pathname }, data || {}));\n  }\n  if (debugEnabled) {\n    window.addEventListener('error', function (ev) { logDebug('client_error', { message: String(ev.message || 'error') }); });\n    window.addEventListener('unhandledrejection', function (ev) { logDebug('client_error', { message: String(ev.reason || 'rejection') }); });\n    document.addEventListener('click', function (ev) {\n      var el = ev.target && ev.target.closest ? ev.target.closest('[data-testid],button,a') : ev.target;\n      if (!el) return;\n      logDebug('click', { testid: el.getAttribute ? (el.getAttribute('data-testid') || '') : '', tag: String(el.tagName || ''), label: String(el.textContent || '').trim().slice(0, 64), x: ev.clientX || 0, y: ev.clientY || 0 });\n    });\n    document.addEventListener('change', function (ev) {\n      var el = ev.target;\n      if (!el || !el.getAttribute) return;\n      logDebug('input_change', { testid: el.getAttribute('data-testid') || '', name: el.getAttribute('name') || '' });\n    });\n  }\n  var savedTheme = window.localStorage ? window.localStorage.getItem('sov-theme') : null;\n  if (savedTheme === 'light') document.documentElement.removeAttribute('data-theme');\n  else if (savedTheme === 'dark') document.documentElement.setAttribute('data-theme', 'dark');\n  var themeBtn = document.getElementById('sov-theme-toggle');\n  if (themeBtn) {\n    themeBtn.addEventListener('click', function () {\n      var isDark = document.documentElement.getAttribute('data-theme') === 'dark';\n      if (isDark) { document.documentElement.removeAttribute('data-theme'); if (window.localStorage) window.localStorage.setItem('sov-theme', 'light'); }";
const JS_PART_2 = "      else { document.documentElement.setAttribute('data-theme', 'dark'); if (window.localStorage) window.localStorage.setItem('sov-theme', 'dark'); }\n    });\n  }\n  function toggleDrawer(id, open) {\n    var el = document.getElementById(id);\n    if (!el) return;\n    if (open) {\n      el.removeAttribute('hidden');\n      window.requestAnimationFrame(function () { el.classList.add('sov-drawer-visible'); });\n    } else {\n      el.classList.remove('sov-drawer-visible');\n      window.setTimeout(function () { if (!el.classList.contains('sov-drawer-visible')) el.setAttribute('hidden', ''); }, 180);\n    }\n    var anyOpen = document.querySelector('.sov-drawer.sov-drawer-visible, .sov-drawer:not([hidden])');\n    if (open || anyOpen) document.body.classList.add('sov-drawer-open'); else document.body.classList.remove('sov-drawer-open');\n    if (!open) {\n      window.setTimeout(function () {\n        if (!document.querySelector('.sov-drawer.sov-drawer-visible')) document.body.classList.remove('sov-drawer-open');\n      }, 180);\n    }\n  }\n  function handleDataAction(el) {\n    var act = el.getAttribute('data-action');\n    if (!act) return;\n    if (act === 'approve-proposal') {\n      postJson('/api/proposals/approve', { proposalId: Number(el.getAttribute('data-id') || '0') }).then(function (r) { if (r.ok) window.location.reload(); });\n    } else if (act === 'approve-all') {\n      postJson('/api/proposals/approve', {}).then(function (r) { if (r.ok) window.location.reload(); });\n    } else if (act === 'rollback-batch') {\n      postJson('/api/rollback-batch', {}).then(function (r) { if (r.ok) window.location.reload(); });\n    } else if (act === 'reconcile-toggle') {\n      postJson('/api/reconcile', { toggleId: el.getAttribute('data-id') || '' }).then(function (r) { if (r.ok) window.location.reload(); });\n    } else if (act === 'drill-account') {\n      var acct = el.getAttribute('data-account') || '';\n      sendReq('GET', '/api/reports/drill?account=' + encodeURIComponent(acct)).then(function (r) {\n        var box = document.getElementById('sov-drill-output');\n        if (!box) return;\n        if (!r.ok || !r.data.lines) { box.textContent = 'No ledger detail available.'; return; }\n        box.textContent = 'Account ' + acct + ': ' + String(r.data.lines.length) + ' posted line(s), ' + String(r.data.sourceCount || 0) + ' verified source file(s).';\n      });\n    } else if (act === 'checklist-signoff') {\n      postJson('/api/firm/checklist-signoff', { itemId: el.getAttribute('data-id') || '', answer: 'yes' }).then(function (r) { if (r.ok) window.location.reload(); });\n    } else if (act === 'create-bundle') {\n      postJson('/api/firm/bundle', {}).then(function (r) {\n        var st = document.getElementById('sov-bundle-status');\n        if (st) st.textContent = r.ok ? ('Created bundle (' + String(r.data.fileCount) + ' files, sha256: ' + String(r.data.manifestSha256).slice(0, 12) + '...)') : (r.data.error || 'Bundle failed');\n      });\n    } else if (act === 'verify-bundle') {\n      postJson('/api/firm/verify-bundle', {}).then(function (r) {\n        var st = document.getElementById('sov-bundle-status');\n        if (st) st.textContent = r.ok && r.data.ok ? ('Verified ' + String(r.data.verifiedFiles) + ' bundle files OK') : (r.data.error || 'Verification failed');\n      });\n    }\n  }\n  document.addEventListener('click', function (ev) {\n    var t = ev.target && ev.target.closest ? ev.target.closest('[data-open-drawer],[data-close-drawer],[data-action]') : ev.target;\n    if (!t || !t.getAttribute) return;\n    var openId = t.getAttribute('data-open-drawer');\n    if (openId) toggleDrawer(openId, true);\n    var closeId = t.getAttribute('data-close-drawer');\n    if (closeId) toggleDrawer(closeId, false);\n    if (t.tagName !== 'INPUT') handleDataAction(t);";
const JS_PART_3 = "  });\n  document.addEventListener('change', function (ev) {\n    var t = ev.target;\n    if (!t || !t.getAttribute) return;\n    if (t.getAttribute('data-action') === 'reconcile-toggle') handleDataAction(t);\n    if (t.getAttribute('data-testid') === 'view-density-select') {\n      postJson('/api/view-density', { density: t.value }).then(function (r) { if (r.ok) window.location.reload(); });\n    }\n    if (t.getAttribute('data-testid') === 'checklist-entity-select') {\n      postJson('/api/firm/checklist-signoff', { entity: t.value }).then(function (r) { if (r.ok) window.location.reload(); });\n    }\n  });\n  var ROUTE_KEYS = { a: '/reports', r: '/reconcile', i: '/arap', w: '/arap', j: '/transactions', f: '/transactions' };\n  document.addEventListener('keydown', function (ev) {\n    if (ev.shiftKey) return;\n    if (!ev.ctrlKey && !ev.metaKey) return;\n    var k = String(ev.key || '').toLowerCase();\n    if (k === 'k') {\n      ev.preventDefault();\n      logDebug('shortcut', { key: 'Ctrl+K', action: 'open_command_palette' });\n      toggleDrawer('sov-cmd-drawer', true);\n      var inp = document.getElementById('sov-cmd-input');\n      if (inp) inp.focus();\n    } else if (Object.prototype.hasOwnProperty.call(ROUTE_KEYS, k)) {\n      ev.preventDefault();\n      logDebug('shortcut', { key: 'Ctrl+' + k.toUpperCase(), action: ROUTE_KEYS[k] });\n      window.location.href = ROUTE_KEYS[k];\n    }\n  });\n  var switcher = document.getElementById('sov-client-switcher');\n  if (switcher) {\n    switcher.addEventListener('change', function () {\n      postJson('/api/switch-client', { clientId: switcher.value }).then(function (res) { if (res.ok) window.location.reload(); });\n    });\n  }\n  function bindForm(id, handler) {\n    var form = document.getElementById(id);\n    if (!form) return;\n    form.addEventListener('submit', function (ev) {\n      ev.preventDefault();\n      logDebug('form_submit', { formId: id });\n      handler(form);\n    });\n  }\n  bindForm('sov-setup-form', function (form) {\n    var fd = new FormData(form);\n    postJson('/api/setup', {\n      tier: String(fd.get('tier') || 'business'),\n      name: String(fd.get('name') || ''),\n      ownerHandle: String(fd.get('ownerHandle') || 'owner'),";
const JS_PART_4 = "      ownerName: String(fd.get('ownerName') || 'Owner'),\n      templateId: String(fd.get('templateId') || 'sole-prop-schedule-c')\n    }).then(function (res) {\n      var msg = document.getElementById('sov-setup-status');\n      if (res.ok) window.location.href = '/';\n      else if (msg) msg.textContent = (res.data && res.data.error) ? res.data.error : 'Setup failed';\n    });\n  });\n  bindForm('sov-import-form', function () {\n    var fileInput = document.getElementById('sov-import-file');\n    var acctEl = document.getElementById('sov-import-account');\n    var statusEl = document.getElementById('sov-import-status');\n    var file = fileInput && fileInput.files ? fileInput.files[0] : null;\n    if (!file) { if (statusEl) statusEl.textContent = 'Choose a CSV, OFX, XLSX, or PDF file first.'; return; }\n    var reader = new FileReader();\n    reader.onload = function () {\n      var raw = String(reader.result || '');\n      var idx = raw.indexOf(',');\n      var b64 = idx >= 0 ? raw.slice(idx + 1) : '';\n      postJson('/api/import', { filename: file.name, contentBase64: b64, bankAccount: acctEl ? acctEl.value : '1000' }).then(function (res) {\n        if (res.ok) window.location.reload();\n        else if (statusEl) statusEl.textContent = (res.data && res.data.error) ? res.data.error : 'Import failed';\n      });\n    };\n    reader.readAsDataURL(file);\n  });\n  bindForm('sov-reconcile-form', function (form) {\n    var fd = new FormData(form);\n    postJson('/api/reconcile', { statementEnding: String(fd.get('statementEnding') || '0') }).then(function (res) {\n      if (res.ok) window.location.reload();\n    });\n  });\n  bindForm('sov-arap-form', function (form) {\n    var fd = new FormData(form);\n    postJson('/api/arap/doc', {\n      kind: String(fd.get('kind') || 'ar'),\n      counterparty: String(fd.get('counterparty') || ''),\n      dueDate: String(fd.get('dueDate') || ''),\n      amount: String(fd.get('amount') || '0')\n    }).then(function (res) {\n      var st = document.getElementById('sov-arap-status');\n      if (res.ok) window.location.reload();\n      else if (st) st.textContent = (res.data && res.data.error) ? res.data.error : 'Save failed';\n    });\n  });\n";

const JS_PART_5 = "  document.addEventListener('click', function (ev) {\n" +
  "    var btn = ev.target && ev.target.closest ? ev.target.closest('[data-action]') : null;\n" +
  "    if (!btn) return;\n" +
  "    var act = btn.getAttribute('data-action');\n" +
  "    if (act === 'universal-ingest') {\n" +
  "      var fi = document.getElementById('sov-universal-file');\n" +
  "      var out = document.getElementById('sov-universal-result');\n" +
  "      var file = fi && fi.files ? fi.files[0] : null;\n" +
  "      if (!file) { if (out) out.textContent = 'Select any CSV, OFX, PDF, or Office file first.'; return; }\n" +
  "      var reader = new FileReader();\n" +
  "      reader.onload = function () {\n" +
  "        var raw = String(reader.result || '');\n" +
  "        var b64 = raw.indexOf(',') >= 0 ? raw.slice(raw.indexOf(',') + 1) : '';\n" +
  "        postJson('/api/ingest/universal', { filename: file.name, contentBase64: b64 }).then(function (r) {\n" +
  "          if (!out) return;\n" +
  "          if (r.ok) {\n" +
  "            var warn = r.data.warning ? (' ' + r.data.warning) : '';\n" +
  "            out.textContent = 'Ingested ' + r.data.kind + ' (fidelity ' + r.data.fidelityScore + '/100, ' + r.data.reviewTier + ', flags: ' + (r.data.reviewFlags ? r.data.reviewFlags.length : 0) + ')' + warn;\n" +
  "            window.location.reload();\n" +
  "          } else out.textContent = (r.data && r.data.error) ? r.data.error : 'Universal ingest failed';\n" +
  "        });\n" +
  "      };\n" +
  "      reader.readAsDataURL(file);\n" +
  "    } else if (act === 'binder-search') {\n" +
  "      var qEl = document.getElementById('sov-binder-query');\n" +
  "      var rEl = document.getElementById('sov-binder-results');\n" +
  "      var q = qEl ? String(qEl.value || '').trim() : '';\n" +
  "      sendReq('GET', '/api/binder/search?q=' + encodeURIComponent(q)).then(function (r) {\n" +
  "        if (!rEl) return;\n" +
  "        if (!r.ok) { rEl.textContent = 'Search failed'; return; }\n" +
  "        var hits = r.data.hits || [];\n" +
  "        rEl.textContent = hits.length === 0 ? 'No matches.' : hits.map(function (h) { return '[' + h.score + '] ' + h.docId + ' (' + h.sourceFile + '): ' + h.snippet; }).join(' | ');\n" +
  "      });\n" +
  "    } else if (act === 'tax-handoff') {\n" +
  "      var pEl = document.getElementById('sov-tax-handoff-preview');\n" +
  "      sendReq('GET', '/api/tax/handoff').then(function (r) {\n" +
  "        if (!pEl) return;\n" +
  "        if (!r.ok) { pEl.textContent = 'Tax handoff failed'; return; }\n" +
  "        pEl.textContent = 'Seal: ' + r.data.sealSha256 + ' | Adapters: ' + (r.data.availableAdapters || []).join(', ') + '\\\n' + (r.data.txfPreview || '');\n" +
  "      });\n" +
  "    } else if (act === 'suite-status') {\n" +
  "      var sEl = document.getElementById('sov-suite-status-panel');\n" +
  "      sendReq('GET', '/api/suite/status').then(function (r) {\n" +
  "        if (!sEl) return;\n" +
  "        if (!r.ok) { sEl.textContent = 'Status unavailable'; return; }\n" +
  "        sEl.textContent = (r.data.packages || []).map(function (p) { return p.name + ' [' + p.mode + ']'; }).join(' · ');\n" +
  "      });\n" +
  "    } else if (act === 'kg-search') {\n" +
  "      var kq = document.getElementById('sov-kg-search-input');\n" +
  "      var kr = document.getElementById('sov-kg-search-results');\n" +
  "      sendReq('GET', '/api/kg/search?q=' + encodeURIComponent(kq ? kq.value : '')).then(function (r) {\n" +
  "        if (!kr) return;\n" +
  "        if (!r.ok) { kr.textContent = 'KG search failed'; return; }\n" +
  "        var hits = r.data.hits || [];\n" +
  "        kr.textContent = hits.length === 0 ? 'No KG matches.' : hits.map(function (h) { return h.nodeId + ' [' + h.nodeType + '] ' + h.title; }).join(' | ');\n" +
  "      });\n" +
  "    } else if (act === 'kg-neighbors') {\n" +
  "      var ni = document.getElementById('sov-kg-neighbors-input');\n" +
  "      var nr = document.getElementById('sov-kg-neighbors-results');\n" +
  "      sendReq('GET', '/api/kg/neighbors?nodeId=' + encodeURIComponent(ni ? ni.value : '') + '&maxHops=2').then(function (r) {\n" +
  "        if (!nr) return;\n" +
  "        if (!r.ok) { nr.textContent = (r.data && r.data.error) || 'Traversal failed'; return; }\n" +
  "        var nb = r.data.neighbors || [];\n" +
  "        nr.textContent = nb.length === 0 ? 'No neighbors found.' : nb.map(function (n) { return 'hop ' + n.hop + ' (' + n.viaEdgeType + ') ' + n.nodeId + ' ' + n.title; }).join(' | ');\n" +
  "      });\n" +
  "    } else if (act === 'kg-verify') {\n" +
  "      var vr = document.getElementById('sov-kg-search-results');\n" +
  "      sendReq('GET', '/api/kg/verify').then(function (r) {\n" +
  "        if (!vr) return;\n" +
  "        if (!r.ok) { vr.textContent = 'Verify failed'; return; }\n" +
  "        vr.textContent = 'Client chain ok=' + Boolean(r.data.client && r.data.client.ok) + ' (' + (r.data.client ? r.data.client.count : 0) + ' entries)';\n" +
  "      });\n" +
  "    } else if (act === 'kg-promote') {\n" +
  "      var pn = document.getElementById('sov-kg-promote-node');\n" +
  "      var pr = document.getElementById('sov-kg-promote-rationale');\n" +
  "      var ps = document.getElementById('sov-kg-promote-status');\n" +
  "      postJson('/api/kg/promote', { clientNodeId: pn ? pn.value : '', rationale: pr ? pr.value : '' }).then(function (r) {\n" +
  "        if (!ps) return;\n" +
  "        ps.textContent = r.ok ? ('Proposed ' + r.data.proposal.proposalId) : ((r.data && r.data.error) || 'Promotion rejected');\n" +
  "      });\n" +
  "    } else if (act === 'kg-approve' || act === 'kg-reject') {\n" +
  "      var pid = btn.getAttribute('data-proposal-id') || '';\n" +
  "      var ps2 = document.getElementById('sov-kg-promote-status');\n" +
  "      postJson('/api/kg/promote/decide', { proposalId: pid, decision: act === 'kg-approve' ? 'approve' : 'reject', reviewer: 'owner', notes: 'UI review' }).then(function (r) {\n" +
  "        if (!ps2) return;\n" +
  "        ps2.textContent = r.ok ? ('Decision recorded for ' + pid) : ((r.data && r.data.error) || 'Decision failed');\n" +
  "      });\n" +
  "    }\n" +
  "  });\n";

const JS_CLOSE = "})();";

const CLIENT_SECTIONS: readonly string[] = [
  JS_PART_1,
  JS_PART_2,
  JS_PART_3,
  JS_PART_4,
  JS_PART_5,
  JS_PART_MULTIBOOK_ASSURANCE,
  JS_PART_SCHEDULES_COSTING,
  JS_PART_FORENSIC,
  JS_PART_PERIOD_CLOSE,
  JS_PART_PAYROLL_MIGRATIONS,
  JS_PART_PLATFORM,
  JS_PART_BYOK_PRINTER,
  JS_PART_STORAGE_GRAPH,
  JS_PART_ROUND5,
  JS_PART_ROUND6,
  JS_PART_ROUND7,
  JS_PART_ROUND8,
  JS_PART_ROUND3_HUB_LICENSE,
  JS_CLOSE,
];

function joinClientSections(sections: readonly string[]): string {
  return sections.join('\n');
}

const BUILT_APP_JS = joinClientSections(CLIENT_SECTIONS);

/** Returns the offline CSP-safe client JavaScript served at `/assets/app.js`. */
export function buildClientAppJs(): string {
  return `${BUILT_APP_JS}\n${JS_SUPPORT_INFO}`;
}

