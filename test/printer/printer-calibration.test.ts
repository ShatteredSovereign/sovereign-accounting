import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import {
  deletePrinterProfile,
  getCheckTemplateBoxes,
  getPrinterProfile,
  listPrinterProfiles,
  mmToPt,
  ptToMm,
  renderAlignmentTestHtml,
  renderAlignmentTestSvg,
  savePrinterProfile,
  type CheckStockTemplateId,
  type PrintDocumentType,
} from '../../src/printer/index.ts';
import { startSaUiServer } from '../../src/ui/server.ts';

function makeTempDir(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

describe('In-App Printer Profiles & Pre-Printed Form / Check-Stock Calibration', () => {
  it('seeds defaults for all 4 document types and synchronizes mm/pt offsets atomically', () => {
    const dir = makeTempDir('sov-printer-');
    try {
      const defaults = listPrinterProfiles(dir);
      assert.equal(defaults.length, 4);
      const types = new Set(defaults.map((p) => p.documentType));
      assert.ok(types.has('payroll-check'));
      assert.ok(types.has('irs-w2'));
      assert.ok(types.has('irs-1099'));
      assert.ok(types.has('financial-report'));

      // Save in mm
      const savedMm = savePrinterProfile(dir, {
        name: 'HP LaserJet Pro — Middle Check',
        documentType: 'payroll-check',
        checkStockTemplate: 'middle-check',
        offsetX: 2.5,
        offsetY: -1.5,
        unit: 'mm',
      });
      assert.equal(savedMm.offsetXMm, 2.5);
      assert.equal(savedMm.offsetYMm, -1.5);
      assert.equal(savedMm.offsetXPt, mmToPt(2.5));
      assert.equal(savedMm.offsetYPt, mmToPt(-1.5));

      // Save in pt
      const savedPt = savePrinterProfile(dir, {
        name: 'Brother W-2 Tray',
        documentType: 'irs-w2',
        offsetX: 7.2,
        offsetY: -3.6,
        unit: 'pt',
      });
      assert.equal(savedPt.offsetXPt, 7.2);
      assert.equal(savedPt.offsetYPt, -3.6);
      assert.equal(savedPt.offsetXMm, ptToMm(7.2));
      assert.equal(savedPt.offsetYMm, ptToMm(-3.6));
      assert.equal(savedPt.checkStockTemplate, null);

      assert.ok(getPrinterProfile(dir, savedMm.id) !== null);
      assert.equal(deletePrinterProfile(dir, savedMm.id), true);
      assert.equal(getPrinterProfile(dir, savedMm.id), null);
      assert.equal(deletePrinterProfile(dir, '__proto__'), false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('validates all 4 check-stock templates and rejects NaN, overflow, and prototype pollution (FM-014, FM-029)', () => {
    const templates: readonly CheckStockTemplateId[] = ['top-check', 'middle-check', 'bottom-check', '3-per-page'];
    for (const tpl of templates) {
      const boxes = getCheckTemplateBoxes(tpl);
      assert.ok(boxes.some((b) => b.label.includes('Payee')));
      assert.ok(boxes.some((b) => b.label.includes('Date')));
      assert.ok(boxes.some((b) => b.label.includes('Amount ($)')));
      assert.ok(boxes.some((b) => b.label.includes('MICR')));
    }
    assert.equal(getCheckTemplateBoxes('3-per-page').length, 21);

    const dir = makeTempDir('sov-printer-adv-');
    try {
      assert.throws(() =>
        savePrinterProfile(dir, {
          name: 'Bad NaN',
          documentType: 'payroll-check',
          offsetX: Number.NaN,
          offsetY: 0,
        }),
      );
      assert.throws(() =>
        savePrinterProfile(dir, {
          name: 'Bad Inf',
          documentType: 'payroll-check',
          offsetX: Number.POSITIVE_INFINITY,
          offsetY: 0,
        }),
      );
      assert.throws(() =>
        savePrinterProfile(dir, {
          name: 'Overflow mm',
          documentType: 'payroll-check',
          offsetX: 55,
          offsetY: 0,
          unit: 'mm',
        }),
      );
      assert.throws(() =>
        savePrinterProfile(dir, {
          name: 'Overflow pt',
          documentType: 'payroll-check',
          offsetX: 0,
          offsetY: -200,
          unit: 'pt',
        }),
      );
      assert.throws(() =>
        savePrinterProfile(dir, {
          id: '__proto__',
          name: 'Proto Attack',
          documentType: 'payroll-check',
          offsetX: 0,
          offsetY: 0,
        }),
      );
      assert.throws(() =>
        savePrinterProfile(dir, {
          name: 'constructor',
          documentType: 'payroll-check',
          offsetX: 0,
          offsetY: 0,
        }),
      );
      assert.throws(() =>
        savePrinterProfile(dir, {
          name: 'Bad DocType',
          documentType: 'bogus' as PrintDocumentType,
          offsetX: 0,
          offsetY: 0,
        }),
      );
      assert.throws(() =>
        savePrinterProfile(dir, {
          name: 'Bad Template',
          documentType: 'payroll-check',
          checkStockTemplate: 'bogus' as CheckStockTemplateId,
          offsetX: 0,
          offsetY: 0,
        }),
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('generates exact-scale plain-paper alignment SVG and printable HTML for checks, W-2, 1099, and reports', () => {
    const dir = makeTempDir('sov-printer-pages-');
    try {
      const profiles = listPrinterProfiles(dir);
      for (const p of profiles) {
        const svg = renderAlignmentTestSvg(p);
        assert.ok(svg.includes('<svg'));
        assert.ok(svg.includes('215.9mm'));
        assert.ok(svg.includes('279.4mm'));
        assert.ok(svg.includes('20mm'));
        const html = renderAlignmentTestHtml(p);
        assert.ok(html.includes('@page { size: letter; margin: 0; }'));
        assert.ok(html.includes('Plain-Paper Alignment Test'));
      }
      const w2 = getPrinterProfile(dir, 'default-irs-w2');
      assert.ok(w2 !== null);
      assert.ok(renderAlignmentTestSvg(w2).includes('Box 1: Wages, tips'));

      const f1099 = getPrinterProfile(dir, 'default-irs-1099');
      assert.ok(f1099 !== null);
      assert.ok(renderAlignmentTestSvg(f1099).includes('Box 1: Nonemployee Comp'));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('serves printer profile CRUD and plain-paper alignment test pages over the UI API', async () => {
    const workDir = makeTempDir('sov-printer-ui-w-');
    const dataDir = makeTempDir('sov-printer-ui-d-');
    const srv = await startSaUiServer({ dir: workDir, dataDir, port: 0 });
    try {
      const listRes = await fetch(`${srv.url}/api/printer/profiles`);
      assert.equal(listRes.status, 200);
      const listJson = (await listRes.json()) as { profiles: unknown[] };
      assert.equal(listJson.profiles.length, 4);

      const createRes = await fetch(`${srv.url}/api/printer/profiles`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Sovereign-CSRF': srv.csrfToken },
        body: JSON.stringify({
          name: 'Office Laser — 3-Per-Page',
          documentType: 'payroll-check',
          checkStockTemplate: '3-per-page',
          offsetX: 1.5,
          offsetY: -0.75,
          unit: 'mm',
        }),
      });
      assert.equal(createRes.status, 200);
      const created = (await createRes.json()) as { profile: { id: string; offsetXMm: number } };
      assert.equal(created.profile.offsetXMm, 1.5);

      const htmlPage = await fetch(`${srv.url}/api/printer/test-page?id=${encodeURIComponent(created.profile.id)}&format=html`);
      assert.equal(htmlPage.status, 200);
      const htmlText = await htmlPage.text();
      assert.ok(htmlText.includes('Office Laser — 3-Per-Page'));
      assert.ok(htmlText.includes('MICR Routing / Account Line'));

      const svgPage = await fetch(`${srv.url}/api/printer/test-page?id=${encodeURIComponent(created.profile.id)}&format=svg`);
      assert.equal(svgPage.status, 200);
      assert.ok((await svgPage.text()).includes('<svg'));

      const missing = await fetch(`${srv.url}/api/printer/test-page?id=nonexistent`);
      assert.equal(missing.status, 404);

      const delRes = await fetch(`${srv.url}/api/printer/profiles/delete`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Sovereign-CSRF': srv.csrfToken },
        body: JSON.stringify({ id: created.profile.id }),
      });
      assert.equal(delRes.status, 200);

      // Initialize books and verify /settings renders both new UI cards
      await fetch(`${srv.url}/api/setup`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Sovereign-CSRF': srv.csrfToken },
        body: JSON.stringify({ tier: 'business', name: 'Printer Test Co', ownerHandle: 'owner', ownerName: 'Owner' }),
      });
      const settingsHtml = await (await fetch(`${srv.url}/settings`)).text();
      assert.ok(settingsHtml.includes('data-testid="byok-chat-panel"'));
      assert.ok(settingsHtml.includes('data-testid="printer-calibration-panel"'));
    } finally {
      await srv.close();
      rmSync(workDir, { recursive: true, force: true });
      rmSync(dataDir, { recursive: true, force: true });
    }
  });
});
