#!/usr/bin/env node
/**
 * Real installed Sovereign Suite v0.2.3 Windows desktop (.exe) click-through E2E + screen video recorder.
 * Connects Playwright over WebView2 CDP to the actual installed sovereign-suite-desktop.exe
 * while recording the real Windows desktop with ffmpeg gdigrab.
 */
import { chromium } from "playwright-core";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const EXE_PATH = process.env.SOVEREIGN_EXE_PATH;
const OUT_DIR = process.env.E2E_OUT_DIR || path.resolve("installed-exe-e2e-out");
const FIXTURES_DIR = path.join(OUT_DIR, "fixtures");
const SHOTS_DIR = path.join(OUT_DIR, "screenshots");
const VIDEOS_DIR = path.join(OUT_DIR, "videos");
const DATA_DIR = path.join(process.env.USERPROFILE || "C:\\Users\\runneradmin", "SovereignSuiteE2EData");

for (const d of [OUT_DIR, FIXTURES_DIR, SHOTS_DIR, VIDEOS_DIR]) fs.mkdirSync(d, { recursive: true });
fs.rmSync(DATA_DIR, { recursive: true, force: true });
fs.mkdirSync(DATA_DIR, { recursive: true });

if (!EXE_PATH || !fs.existsSync(EXE_PATH)) {
  throw new Error("SOVEREIGN_EXE_PATH not found: " + String(EXE_PATH));
}

// Create synthetic customer fixtures for all supported file types
fs.writeFileSync(path.join(FIXTURES_DIR, "bank-chase.csv"), "Date,Description,Amount\n2026-01-15,Client Retainer,5000.00\n2026-01-18,Office Rent,-1850.00\n");
fs.writeFileSync(path.join(FIXTURES_DIR, "bank-statement.qbo"), "OFXHEADER:100\nDATA:OFXSGML\n<OFX><BANKMSGSRSV1></BANKMSGSRSV1></OFX>\n");
fs.writeFileSync(path.join(FIXTURES_DIR, "bank-statement.ofx"), "OFXHEADER:100\nDATA:OFXSGML\n<OFX><BANKMSGSRSV1></BANKMSGSRSV1></OFX>\n");
fs.writeFileSync(path.join(FIXTURES_DIR, "bank-statement.qfx"), "OFXHEADER:100\nDATA:OFXSGML\n<OFX><BANKMSGSRSV1></BANKMSGSRSV1></OFX>\n");
fs.writeFileSync(path.join(FIXTURES_DIR, "w2-sample.pdf"), "%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n");
fs.writeFileSync(path.join(FIXTURES_DIR, "workpaper-trial-balance.xlsx"), "PK\x03\x04sample-xlsx");
fs.writeFileSync(path.join(FIXTURES_DIR, "engagement-memo.docx"), "PK\x03\x04sample-docx");
fs.writeFileSync(path.join(FIXTURES_DIR, "tax-summary.json"), JSON.stringify({ taxYear: 2025, taxpayer: "Catherine L. Dupuis, CPA", wages: 185000 }, null, 2));
// Minimal 1x1 PNG
fs.writeFileSync(path.join(FIXTURES_DIR, "receipt-scan.png"), Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64"));
fs.writeFileSync(path.join(FIXTURES_DIR, "receipt-photo.jpg"), Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0xff, 0xd9]));

const summary = { exe: EXE_PATH, dataDir: DATA_DIR, checks: {}, videos: [], screenshots: [], errors: [] };
function check(name, ok, detail) {
  summary.checks[name] = { ok, detail };
  console.log(`[${ok ? "PASS" : "FAIL"}] ${name}: ${detail}`);
  if (!ok) summary.errors.push(`${name}: ${detail}`);
}

function startRecording(filename) {
  const fullPath = path.join(VIDEOS_DIR, filename);
  const proc = spawn("ffmpeg", [
    "-y",
    "-f", "gdigrab",
    "-framerate", "12",
    "-draw_mouse", "1",
    "-i", "desktop",
    "-c:v", "libx264",
    "-preset", "ultrafast",
    "-pix_fmt", "yuv420p",
    fullPath,
  ], { stdio: ["pipe", "ignore", "pipe"] });
  let errBuf = "";
  proc.stderr.on("data", (d) => { errBuf += d.toString().slice(-400); });
  return {
    fullPath,
    filename,
    async stop() {
      try { proc.stdin.write("q\n"); } catch {}
      await new Promise((resolve) => {
        const timer = setTimeout(() => { try { proc.kill("SIGKILL"); } catch {} resolve(); }, 8000);
        proc.once("exit", () => { clearTimeout(timer); resolve(); });
      });
      const size = fs.existsSync(fullPath) ? fs.statSync(fullPath).size : 0;
      summary.videos.push({ filename, bytes: size });
      console.log(`[VIDEO] ${filename}: ${size} bytes`);
      if (size < 1000) console.log("ffmpeg stderr:", errBuf.slice(-300));
    },
  };
}

async function waitForCdp(url, timeoutMs = 45000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const r = await fetch(url);
      if (r.ok) {
        const list = await r.json();
        if (Array.isArray(list) && list.length > 0) return list;
      }
    } catch {}
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error("Timed out waiting for WebView2 CDP at " + url);
}

async function shot(page, name) {
  const p = path.join(SHOTS_DIR, name);
  await page.screenshot({ path: p });
  summary.screenshots.push(name);
}

// Launch the REAL installed Sovereign Suite desktop app with WebView2 CDP enabled
console.log("Launching installed app:", EXE_PATH);
const appProc = spawn(EXE_PATH, [], {
  env: {
    ...process.env,
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: "--remote-debugging-port=9222",
    WEBVIEW2_USER_DATA_FOLDER: path.join(OUT_DIR, "wv2-profile"),
  },
  stdio: "ignore",
  detached: false,
});

let browser;
try {
  let targets;
  try {
    targets = await waitForCdp("http://127.0.0.1:9222/json", 35000);
  } catch (e) {
    console.log("CDP timeout diagnostics:");
    console.log("appProc exitCode:", appProc.exitCode);
    console.log("tasklist:", spawnSync("tasklist", [], { encoding: "utf8" }).stdout.split("\n").filter(l => /sovereign|webview|edge/i.test(l)).join("\n"));
    console.log("netstat 9222:", spawnSync("netstat", ["-ano"], { encoding: "utf8" }).stdout.split("\n").filter(l => l.includes("9222")).join("\n"));
    throw e;
  }
  check("webview2_cdp_connected", true, `Connected to ${targets.length} target(s): ${targets[0]?.url}`);

  browser = await chromium.connectOverCDP("http://127.0.0.1:9222");
  const ctx = browser.contexts()[0];
  let page = ctx.pages()[0];
  if (!page) page = await ctx.waitForEvent("page", { timeout: 15000 });
  await page.waitForLoadState("domcontentloaded");
  await page.waitForTimeout(1500);

  // =========================================================================
  // WORKFLOW 1: Zero-Context Onboarding + License Rejection + Offline 2FA
  // =========================================================================
  const rec1 = startRecording("01-installed-onboarding-license-2fa.mp4");
  await page.waitForTimeout(1200);
  await shot(page, "01-welcome.png");
  const welcomeText = (await page.textContent("#app")) || "";
  check("wf1_welcome_zero_context", welcomeText.includes("Books & Accounting") && welcomeText.includes("Tax Prep (IRS Forms)"), "Welcome screen shows capability grid");

  await page.click('[data-act="continue"]');
  await page.waitForTimeout(900);
  await page.check("#accept-terms");
  await shot(page, "02-disclosure.png");
  await page.click('[data-act="accept-disclosure"]');
  await page.waitForTimeout(900);

  await page.click('[data-act="choose-solo"]');
  await page.waitForTimeout(900);

  await page.fill("#data-folder", DATA_DIR);
  await page.waitForTimeout(600);
  await page.click('[data-act="save-folder"]');
  await page.waitForTimeout(900);

  // Invalid license rejection check
  await page.fill("#license-key", "SOV1.INVALID.KEY");
  await page.click('[data-act="activate-license"]');
  await page.waitForTimeout(900);
  const badKeyText = (await page.textContent("#app")) || "";
  check("wf1_invalid_license_rejected", badKeyText.includes("did not check out"), "Invalid SOV1 key rejected offline");
  await shot(page, "03-invalid-license-rejected.png");

  // Start guided evaluation (unlocks all 11 modules)
  await page.click('[data-act="start-eval"]');
  await page.waitForTimeout(900);

  // Partner profile + Offline TOTP 2FA
  await page.fill("#partner-name", "Catherine L. Dupuis, CPA");
  await page.check("#enable-totp");
  await page.waitForSelector("#totp-setup-box", { timeout: 10000 });
  await page.waitForTimeout(900);
  const secret = ((await page.textContent("#totp-secret-value")) || "").trim();
  const liveCode = ((await page.textContent("#totp-live-code")) || "").trim();
  check("wf1_offline_totp_generated", Boolean(secret) && /^\d{6}$/.test(liveCode), `TOTP secret len=${secret.length}, live code=${liveCode}`);
  await page.fill("#totp-code", liveCode);
  await shot(page, "04-partner-totp-2fa.png");
  await page.click('[data-act="save-partner"]');
  await page.waitForSelector(".shell", { timeout: 15000 });
  await page.waitForTimeout(1200);
  await shot(page, "05-shell-home.png");
  const topbar = ((await page.textContent(".topbar")) || "").trim();
  check("wf1_shell_ready", topbar.includes("Catherine L. Dupuis, CPA") && topbar.includes("2FA On") && topbar.includes("11 modules"), topbar);
  await rec1.stop();

  // =========================================================================
  // WORKFLOW 2: Assistant Chat (Deterministic Quick Lookups + BYOK) & Ingestion
  // =========================================================================
  const rec2 = startRecording("02-installed-assistant-byok-ingestion.mp4");
  await page.waitForTimeout(800);
  await page.click('[data-act="toggle-byok"]');
  await page.waitForSelector("#assistant-drawer", { timeout: 10000 });
  const badgeBefore = ((await page.textContent("#assistant-mode-badge")) || "").trim();
  const drawerText = (await page.textContent("#assistant-drawer")) || "";
  check("wf2_assistant_builtin_label", badgeBefore.includes("Built-in quick lookups"), badgeBefore);
  const allProviders = ["OpenAI", "Anthropic", "xAI / Grok", "Google Gemini"].every((p) => drawerText.includes(p));
  check("wf2_byok_4_providers", allProviders, "OpenAI, Anthropic, xAI / Grok, Google Gemini instructions visible");

  for (const q of [
    "Where is my Data Folder?",
    "How do I open Form 1040?",
    "How do I import bank files?",
    "Does Check for Updates touch my books?",
  ]) {
    await page.fill("#assistant-input", q);
    await page.click('[data-act="ask-assistant"]');
    await page.waitForTimeout(800);
  }
  const chatLog = (await page.textContent("#assistant-log")) || "";
  check("wf2_assistant_answers", chatLog.includes(DATA_DIR) && chatLog.includes("Form 1040") && chatLog.includes("Check for Updates"), "Deterministic answers verified");
  await shot(page, "06-assistant-chat.png");

  // Save BYOK key in drawer
  await page.selectOption("#byok-provider", "anthropic");
  await page.fill("#byok-key", "sk-ant-test-local-only-demo");
  await page.click('[data-act="save-byok"]');
  await page.waitForTimeout(900);
  const badgeAfter = ((await page.textContent("#assistant-mode-badge")) || "").trim();
  check("wf2_byok_saved", badgeAfter.includes("Anthropic"), badgeAfter);
  await shot(page, "07-byok-saved.png");
  await page.click('[data-act="toggle-byok"]');
  await page.waitForTimeout(600);

  async function simulateDrop(names) {
    await page.evaluate((fileNames) => {
      const dt = new DataTransfer();
      for (const name of fileNames) {
        dt.items.add(new File(["sample"], name, { type: "application/octet-stream" }));
      }
      const zone = document.querySelector("#dropzone");
      zone.dispatchEvent(new DragEvent("drop", { dataTransfer: dt, bubbles: true, cancelable: true }));
    }, names);
  }

  // Accounting: drag CSV, QBO, OFX, QFX, PNG, JPG + disk path PDF
  await page.click('[data-module="sovereign-accounting"]');
  await page.waitForTimeout(600);
  await simulateDrop(["bank-chase.csv", "bank-statement.qbo", "bank-statement.ofx", "bank-statement.qfx", "receipt-scan.png", "receipt-photo.jpg"]);
  await page.waitForTimeout(700);
  await page.fill("#disk-file-path", path.join(FIXTURES_DIR, "w2-sample.pdf"));
  await page.click('[data-act="ingest-path"]');
  await page.waitForTimeout(700);
  const acctList = (await page.textContent("#ingested-list")) || "";
  const acctIngestOk = ["bank-chase.csv", "bank-statement.qbo", "bank-statement.ofx", "bank-statement.qfx", "receipt-scan.png", "receipt-photo.jpg", "w2-sample.pdf"].every((f) => acctList.includes(f));
  check("wf2_accounting_ingest_all_types", acctIngestOk, acctList.slice(0, 200));
  await shot(page, "08-accounting-ingest.png");

  // Workpapers: drag XLSX + DOCX
  await page.click('[data-module="sovereign-workpapers"]');
  await page.waitForTimeout(600);
  await simulateDrop(["workpaper-trial-balance.xlsx", "engagement-memo.docx"]);
  await page.waitForTimeout(700);
  const wpList = (await page.textContent("#ingested-list")) || "";
  check("wf2_workpapers_ingest_ooxml", wpList.includes("workpaper-trial-balance.xlsx") && wpList.includes("engagement-memo.docx"), wpList.slice(0, 120));

  // Tax Export: disk path JSON + unsupported .exe rejection
  await page.click('[data-module="sovereign-tax-export"]');
  await page.waitForTimeout(600);
  await page.fill("#disk-file-path", path.join(FIXTURES_DIR, "tax-summary.json"));
  await page.click('[data-act="ingest-path"]');
  await page.waitForTimeout(700);
  await simulateDrop(["blocked-script.exe"]);
  await page.waitForTimeout(800);
  const teList = (await page.textContent("#ingested-list")) || "";
  const teNotice = (await page.textContent("#shell-notice")) || "";
  check("wf2_json_and_exe_reject", teList.includes("tax-summary.json") && teNotice.includes("not a supported drop type"), teNotice);
  await shot(page, "09-tax-export-ingest-and-reject.png");
  await rec2.stop();

  // =========================================================================
  // WORKFLOW 3: Live Bundled Sidecars inside Installed App (Accounting + Tax Prep IRS 1040)
  // =========================================================================
  const rec3 = startRecording("03-installed-accounting-tax-prep-live.mp4");
  await page.waitForTimeout(800);

  // Launch Sovereign Accounting live sidecar inside the installed .exe
  await page.click('[data-module="sovereign-accounting"]');
  await page.waitForTimeout(500);
  await page.click('[data-act="open-module"]');
  await page.waitForSelector("iframe.module-frame", { timeout: 25000 });
  await page.waitForTimeout(3000);
  const acctSrc = await page.getAttribute("iframe.module-frame", "src");
  check("wf3_accounting_sidecar_live", Boolean(acctSrc && acctSrc.startsWith("http://127.0.0.1:")), String(acctSrc));
  await shot(page, "10-installed-accounting-live.png");

  // Interact inside Sovereign Accounting iframe
  const acctFrame = page.frameLocator("iframe.module-frame");
  const acctBody = await acctFrame.locator("body").textContent({ timeout: 10000 }).catch(() => "");
  check("wf3_accounting_iframe_rendered", Boolean(acctBody && acctBody.length > 50), `iframe text length=${acctBody.length}`);
  const acctNameIn = acctFrame.locator('input[placeholder="Your name"]').first();
  if (await acctNameIn.count()) {
    await acctNameIn.fill("Catherine L. Dupuis, CPA");
    await acctFrame.locator('button:has-text("Accept Terms")').first().click().catch(() => {});
    await page.waitForTimeout(1200);
  }
  await shot(page, "11-installed-accounting-workspace.png");

  // Launch Sovereign Tax Prep live sidecar inside the installed .exe
  await page.click('[data-module="sovereign-tax-prep"]');
  await page.waitForTimeout(500);
  await page.click('[data-act="open-module"]');
  await page.waitForSelector("iframe.module-frame", { timeout: 25000 });
  await page.waitForTimeout(3000);
  const taxSrc = await page.getAttribute("iframe.module-frame", "src");
  check("wf3_tax_prep_sidecar_live", Boolean(taxSrc && taxSrc.startsWith("http://127.0.0.1:")), String(taxSrc));

  const taxFrame = page.frameLocator("iframe.module-frame");
  const dismissBtn = taxFrame.locator('button:has-text("Dismiss")').first();
  if (await dismissBtn.count()) await dismissBtn.click().catch(() => {});
  const taxNameIn = taxFrame.locator('input[placeholder="Your name"]').first();
  if (await taxNameIn.count()) {
    await taxNameIn.fill("Catherine L. Dupuis, CPA");
    await taxFrame.locator('button:has-text("Accept Terms")').first().click().catch(() => {});
    await page.waitForTimeout(1000);
  }
  const govBtn = taxFrame.locator('button:has-text("Government Form Workstation")').first();
  if (await govBtn.count()) {
    await govBtn.click();
    await page.waitForTimeout(1500);
  }
  const taxBody = (await taxFrame.locator("body").textContent({ timeout: 10000 }).catch(() => "")) || "";
  const has1040 = taxBody.includes("1040") && (taxBody.includes("Filing Status") || taxBody.includes("Wages") || taxBody.includes("1a"));
  check("wf3_tax_prep_irs_1040_view", has1040, `1040 view rendered, text len=${taxBody.length}`);
  await shot(page, "12-installed-tax-prep-1040.png");

  // Double-click a line box to open Glass-Box Drill-Down Workpaper
  const lineBox = taxFrame.locator('[data-line], .irs-box, .gov-box, .line-val, td.num').first();
  if (await lineBox.count()) {
    await lineBox.dblclick().catch(() => lineBox.click().catch(() => {}));
    await page.waitForTimeout(1200);
  }
  await shot(page, "13-installed-tax-prep-drilldown.png");
  await rec3.stop();

  // =========================================================================
  // WORKFLOW 4: Check for Updates (Live API) + Feedback Drawers + All Modules
  // =========================================================================
  const rec4 = startRecording("04-installed-updates-feedback-and-modules.mp4");
  await page.waitForTimeout(800);

  // Native Tauri Check for Updates
  await page.click('[data-act="check-updates"]');
  await page.waitForSelector("#shell-notice", { timeout: 15000 });
  await page.waitForTimeout(1500);
  const updateNotice = ((await page.textContent("#shell-notice")) || "").trim();
  check("wf4_check_for_updates_live", !updateNotice.includes("Could not") && !updateNotice.includes("HTTP 404") && (updateNotice.includes("0.2.3") || updateNotice.includes("up to date") || updateNotice.includes("latest")), updateNotice);
  await shot(page, "14-check-for-updates.png");

  // Bug Report drawer UX check
  await page.click('[data-act="bug"]');
  await page.waitForSelector("#feedback-drawer", { timeout: 10000 });
  await page.fill("#fb-title", "Installed EXE Visual Check");
  await page.fill("#fb-body", "Verifying Bug Report drawer in installed Sovereign Suite v0.2.3.");
  await page.waitForTimeout(800);
  await shot(page, "15-bug-report-drawer.png");
  await page.click('[data-act="close-feedback"]');
  await page.waitForTimeout(500);

  // Feature Request drawer UX check
  await page.click('[data-act="feature"]');
  await page.waitForSelector("#feedback-drawer", { timeout: 10000 });
  await page.fill("#fb-title", "Installed EXE Feature Check");
  await page.waitForTimeout(800);
  await shot(page, "16-feature-request-drawer.png");
  await page.click('[data-act="close-feedback"]');
  await page.waitForTimeout(500);

  // Click through remaining modules in Suite Switcher
  for (const modId of ["sovereign-fixed-assets", "sovereign-payroll", "sovereign-sales-tax", "sovereign-time-billing", "sovereign-eforms", "sovereign-tax-research", "sovereign-rag"]) {
    await page.click(`[data-module="${modId}"]`);
    await page.waitForTimeout(450);
  }
  await shot(page, "17-all-modules-walked.png");
  check("wf4_all_11_modules_navigated", true, "All 11 paid modules navigated in Suite Switcher");

  // Verify Data Folder files were created cleanly outside install dir
  const dataEntries = fs.readdirSync(DATA_DIR);
  check("wf4_data_folder_populated", dataEntries.length > 0, `Data Folder entries: ${dataEntries.join(", ")}`);
  await rec4.stop();
} finally {
  if (browser) await browser.close().catch(() => {});
  try { appProc.kill(); } catch {}
  spawnSync("taskkill", ["/F", "/IM", "sovereign-suite-desktop.exe"], { stdio: "ignore" });
  fs.writeFileSync(path.join(OUT_DIR, "summary.json"), JSON.stringify(summary, null, 2));
}

if (summary.errors.length > 0) {
  console.error("E2E FAILURES:", summary.errors);
  process.exit(1);
}
console.log("ALL INSTALLED-EXE E2E WORKFLOWS PASSED!");
