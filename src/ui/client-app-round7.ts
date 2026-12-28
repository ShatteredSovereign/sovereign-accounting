/**
 * Client-side JS for Round 7: Flagship Theme Label Sync, Full-Suite Replayable Interactive
 * Onboarding Tutorial, and Drag-and-Drop Chat Filing & ACL-Gated Global Intake Tray.
 * Uses only the shared same-origin XHR sendReq/postJson helpers (no raw fetch).
 */
import { SOVEREIGN_TUTORIAL_STEPS } from './tutorial.ts';

const TUTORIAL_STEPS_JSON = JSON.stringify(SOVEREIGN_TUTORIAL_STEPS);

export const JS_PART_ROUND7 =
  `  var r7ThemeBtn = document.getElementById('sov-theme-toggle');\n` +
  `  function syncThemeBtn() {\n` +
  `    if (!r7ThemeBtn) return;\n` +
  `    var isDark = document.documentElement.getAttribute('data-theme') === 'dark';\n` +
  `    r7ThemeBtn.textContent = isDark ? 'Paper-Light' : 'Dark Obsidian';\n` +
  `    r7ThemeBtn.setAttribute('aria-pressed', isDark ? 'false' : 'true');\n` +
  `  }\n` +
  `  syncThemeBtn();\n` +
  `  if (r7ThemeBtn) { r7ThemeBtn.addEventListener('click', syncThemeBtn); }\n` +
  `  var tutSteps = ${TUTORIAL_STEPS_JSON};\n` +
  `  var tutOverlay = document.getElementById('sov-tutorial-overlay');\n` +
  `  var tutTitle = document.getElementById('sov-tutorial-title');\n` +
  `  var tutBody = document.getElementById('sov-tutorial-body');\n` +
  `  var tutProg = document.getElementById('sov-tutorial-progress');\n` +
  `  var tutPrev = document.getElementById('sov-tutorial-prev');\n` +
  `  var tutNext = document.getElementById('sov-tutorial-next');\n` +
  `  var tutClose = document.getElementById('sov-tutorial-close');\n` +
  `  var tutIdx = 0;\n` +
  `  var tutHighlighted = null;\n` +
  `  function clearTutHighlight() {\n` +
  `    if (tutHighlighted && tutHighlighted.classList) tutHighlighted.classList.remove('sov-tutorial-highlight');\n` +
  `    tutHighlighted = null;\n` +
  `  }\n` +
  `  function renderTutStep() {\n` +
  `    var step = tutSteps[tutIdx];\n` +
  `    if (!step || !tutOverlay) return;\n` +
  `    clearTutHighlight();\n` +
  `    if (tutTitle) tutTitle.textContent = step.title;\n` +
  `    if (tutBody) tutBody.textContent = step.body;\n` +
  `    if (tutProg) tutProg.textContent = 'Step ' + String(tutIdx + 1) + ' of ' + String(tutSteps.length);\n` +
  `    if (tutPrev) tutPrev.disabled = tutIdx <= 0;\n` +
  `    if (tutNext) tutNext.textContent = tutIdx >= tutSteps.length - 1 ? 'Finish' : 'Next';\n` +
  `    var target = step.targetSelector ? document.querySelector(step.targetSelector) : null;\n` +
  `    if (target && target.classList) { target.classList.add('sov-tutorial-highlight'); tutHighlighted = target; }\n` +
  `  }\n` +
  `  function openTutorial(startAt) {\n` +
  `    if (!tutOverlay) return;\n` +
  `    tutIdx = typeof startAt === 'number' ? startAt : 0;\n` +
  `    tutOverlay.hidden = false;\n` +
  `    renderTutStep();\n` +
  `  }\n` +
  `  function closeTutorial() {\n` +
  `    if (!tutOverlay) return;\n` +
  `    tutOverlay.hidden = true;\n` +
  `    clearTutHighlight();\n` +
  `    if (window.localStorage) window.localStorage.setItem('sov-tutorial-seen', '1');\n` +
  `  }\n` +
  `  var replayBtn = document.getElementById('sov-replay-tutorial');\n` +
  `  if (replayBtn) replayBtn.addEventListener('click', function () { openTutorial(0); });\n` +
  `  if (tutPrev) tutPrev.addEventListener('click', function () { if (tutIdx > 0) { tutIdx -= 1; renderTutStep(); } });\n` +
  `  if (tutNext) tutNext.addEventListener('click', function () { if (tutIdx < tutSteps.length - 1) { tutIdx += 1; renderTutStep(); } else { closeTutorial(); } });\n` +
  `  if (tutClose) tutClose.addEventListener('click', closeTutorial);\n` +
  `  document.addEventListener('keydown', function (ev) { if (ev.key === 'Escape' && tutOverlay && !tutOverlay.hidden) closeTutorial(); });\n` +
  `  function isBinaryIntakeName(name) {\n` +
  `    return /\\.(png|jpe?g|gif|webp|pdf|xlsx|xls|zip|docx)$/i.test(String(name || ''));\n` +
  `  }\n` +
  `  function readFileText(file, cb) {\n` +
  `    if (!file || typeof FileReader === 'undefined') { cb(''); return; }\n` +
  `    var reader = new FileReader();\n` +
  `    reader.onload = function () { cb(typeof reader.result === 'string' ? reader.result.slice(0, 262144) : ''); };\n` +
  `    reader.onerror = function () { cb(''); };\n` +
  `    reader.readAsText(file);\n` +
  `  }\n` +
  `  function readIntakeFile(file, cb) {\n` +
  `    if (!file || typeof FileReader === 'undefined') { cb({ contentText: '', contentBase64: '' }); return; }\n` +
  `    if (!isBinaryIntakeName(file.name)) {\n` +
  `      readFileText(file, function (txt) { cb({ contentText: txt, contentBase64: '' }); });\n` +
  `      return;\n` +
  `    }\n` +
  `    var reader = new FileReader();\n` +
  `    reader.onload = function () {\n` +
  `      var raw = typeof reader.result === 'string' ? reader.result : '';\n` +
  `      var idx = raw.indexOf(',');\n` +
  `      cb({ contentText: '', contentBase64: idx >= 0 ? raw.slice(idx + 1) : '' });\n` +
  `    };\n` +
  `    reader.onerror = function () { cb({ contentText: '', contentBase64: '' }); };\n` +
  `    reader.readAsDataURL(file);\n` +
  `  }\n` +
  `  function refreshIntakeTrayList() {\n` +
  `    var listEl = document.getElementById('sov-intake-list');\n` +
  `    if (!listEl) return;\n` +
  `    sendReq('GET', '/api/intake/tray').then(function (r) {\n` +
  `      if (!r.ok || !Array.isArray(r.data.items)) return;\n` +
  `      while (listEl.firstChild) listEl.removeChild(listEl.firstChild);\n` +
  `      if (r.data.items.length === 0) {\n` +
  `        var emptyLi = document.createElement('li');\n` +
  `        emptyLi.className = 'sov-metric-sub';\n` +
  `        emptyLi.textContent = 'No documents filed yet.';\n` +
  `        listEl.appendChild(emptyLi);\n` +
  `        return;\n` +
  `      }\n` +
  `      r.data.items.slice(0, 12).forEach(function (it) {\n` +
  `        var li = document.createElement('li');\n` +
  `        li.className = 'sov-check-row';\n` +
  `        var left = document.createElement('div');\n` +
  `        var strong = document.createElement('strong');\n` +
  `        strong.textContent = String(it.safeFilename || '');\n` +
  `        var meta = document.createElement('span');\n` +
  `        meta.className = 'sov-metric-sub';\n` +
  `        meta.textContent = ' ' + String(it.clientId || '') + ' · ' + String(it.source || '') + ' · ' + String(it.workstation || '');\n` +
  `        left.appendChild(strong);\n` +
  `        left.appendChild(meta);\n` +
  `        var badge = document.createElement('span');\n` +
  `        badge.className = it.flagged ? 'sov-badge sov-badge-warn' : 'sov-badge sov-badge-ok';\n` +
  `        badge.textContent = it.flagged ? ('Sanitized (' + String(it.findingCount || 0) + ')') : 'Clean';\n` +
  `        li.appendChild(left);\n` +
  `        li.appendChild(badge);\n` +
  `        listEl.appendChild(li);\n` +
  `      });\n` +
  `    });\n` +
  `  }\n` +
  `  function submitIntakePayload(opts) {\n` +
  `    var statusEl = document.getElementById(opts.statusId);\n` +
  `    postJson('/api/intake/file', {\n` +
  `      targetClientId: opts.clientId,\n` +
  `      filename: opts.filename,\n` +
  `      mimeType: opts.mimeType || 'text/plain',\n` +
  `      contentText: opts.contentText || '',\n` +
  `      contentBase64: opts.contentBase64 || '',\n` +
  `      note: opts.note || '',\n` +
  `      source: opts.source,\n` +
  `    }).then(function (r) {\n` +
  `      if (statusEl) {\n` +
  `        if (r.ok && r.data && r.data.item) {\n` +
  `          var it = r.data.item;\n` +
  `          var flagTxt = it.flagged ? (' [sanitized: ' + String(it.findingCount) + ' finding(s)]') : ' [clean]';\n` +
  `          statusEl.textContent = 'Filed ' + it.safeFilename + ' to ' + it.clientId + flagTxt + ' (audit #' + String((r.data.auditEntry && r.data.auditEntry.seq) || 0) + ')';\n` +
  `        } else {\n` +
  `          statusEl.textContent = 'Error: ' + String((r.data && r.data.error) || 'Filing failed');\n` +
  `        }\n` +
  `      }\n` +
  `      if (r.ok) refreshIntakeTrayList();\n` +
  `    });\n` +
  `  }\n` +
  `  function setDropzoneActive(dz, active) {\n` +
  `    dz.classList.toggle('sov-dropzone-active', active);\n` +
  `    var label = dz.querySelector('.sov-dropzone-label');\n` +
  `    if (!label) return;\n` +
  `    label.textContent = active ? (label.getAttribute('data-active-label') || 'Release to ingest file') : (label.getAttribute('data-idle-label') || 'Drop attachment here');\n` +
  `  }\n` +
  `  function wireDropzone(cfg) {\n` +
  `    var dz = document.getElementById(cfg.zoneId);\n` +
  `    if (!dz) return;\n` +
  `    dz.addEventListener('dragenter', function (ev) { ev.preventDefault(); setDropzoneActive(dz, true); });\n` +
  `    dz.addEventListener('dragover', function (ev) { ev.preventDefault(); setDropzoneActive(dz, true); });\n` +
  `    dz.addEventListener('dragleave', function (ev) { if (ev.relatedTarget && dz.contains(ev.relatedTarget)) return; setDropzoneActive(dz, false); });\n` +
  `    dz.addEventListener('drop', function (ev) {\n` +
  `      ev.preventDefault();\n` +
  `      setDropzoneActive(dz, false);\n` +
  `      var file = ev.dataTransfer && ev.dataTransfer.files && ev.dataTransfer.files[0];\n` +
  `      if (!file) return;\n` +
  `      var sel = document.getElementById(cfg.clientSelectId);\n` +
  `      var noteEl = cfg.noteId ? document.getElementById(cfg.noteId) : null;\n` +
  `      readIntakeFile(file, function (payload) {\n` +
  `        submitIntakePayload({\n` +
  `          clientId: sel ? sel.value : '',\n` +
  `          filename: file.name,\n` +
  `          mimeType: file.type || 'application/octet-stream',\n` +
  `          contentText: payload.contentText,\n` +
  `          contentBase64: payload.contentBase64,\n` +
  `          note: noteEl ? noteEl.value : '',\n` +
  `          source: cfg.source,\n` +
  `          statusId: cfg.statusId,\n` +
  `        });\n` +
  `      });\n` +
  `    });\n` +
  `    var fileInput = cfg.fileInputId ? document.getElementById(cfg.fileInputId) : null;\n` +
  `    if (fileInput) {\n` +
  `      fileInput.addEventListener('change', function () {\n` +
  `        var f = fileInput.files && fileInput.files[0];\n` +
  `        if (!f) return;\n` +
  `        var fnEl = cfg.filenameId ? document.getElementById(cfg.filenameId) : null;\n` +
  `        if (fnEl) fnEl.value = f.name;\n` +
  `        var sel = document.getElementById(cfg.clientSelectId);\n` +
  `        var noteEl = cfg.noteId ? document.getElementById(cfg.noteId) : null;\n` +
  `        readIntakeFile(f, function (payload) {\n` +
  `          submitIntakePayload({\n` +
  `            clientId: sel ? sel.value : '',\n` +
  `            filename: f.name,\n` +
  `            mimeType: f.type || 'application/octet-stream',\n` +
  `            contentText: payload.contentText,\n` +
  `            contentBase64: payload.contentBase64,\n` +
  `            note: noteEl ? noteEl.value : '',\n` +
  `            source: cfg.source,\n` +
  `            statusId: cfg.statusId,\n` +
  `          });\n` +
  `        });\n` +
  `      });\n` +
  `    }\n` +
  `  }\n` +
  `  wireDropzone({ zoneId: 'sov-intake-dropzone', fileInputId: 'sov-intake-file-input', clientSelectId: 'sov-intake-client-select', filenameId: 'sov-intake-filename', noteId: 'sov-intake-note', statusId: 'sov-intake-status', source: 'tray_drop' });\n` +
  `  wireDropzone({ zoneId: 'sov-chat-dropzone', fileInputId: 'sov-chat-file-input', clientSelectId: 'sov-chat-file-client', statusId: 'sov-chat-file-status', source: 'chat_drop' });\n` +
  `  var intakeSubmit = document.getElementById('sov-intake-submit');\n` +
  `  if (intakeSubmit) {\n` +
  `    intakeSubmit.addEventListener('click', function () {\n` +
  `      var sel = document.getElementById('sov-intake-client-select');\n` +
  `      var fnEl = document.getElementById('sov-intake-filename');\n` +
  `      var noteEl = document.getElementById('sov-intake-note');\n` +
  `      submitIntakePayload({\n` +
  `        clientId: sel ? sel.value : '',\n` +
  `        filename: fnEl ? fnEl.value : '',\n` +
  `        note: noteEl ? noteEl.value : '',\n` +
  `        source: 'manual',\n` +
  `        statusId: 'sov-intake-status',\n` +
  `      });\n` +
  `    });\n` +
  `  }\n`;
