import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { Books } from '../../src/core/books.ts';
import { BUILTIN_MODULES, setModuleEnabled } from '../../src/modules/index.ts';
import { JS_PART_PAYROLL_MIGRATIONS } from '../../src/ui/client-app-payroll-migrations.ts';
import { renderFirmScreen } from '../../src/ui/screens/firm.ts';
import { renderSchedulesCard } from '../../src/ui/screens/schedules-card.ts';
import { createWorkspaceSession } from '../../src/ui/workspace-state.ts';

describe('Round 1 Suite Contract & UI Stress-Test Regressions', () => {
  it('aligns local-payroll moduleContractTag with sovereign-payroll (sovereign.payroll.v1)', () => {
    const payrollMod = BUILTIN_MODULES.find((m) => m.id === 'local-payroll');
    assert.ok(payrollMod, 'local-payroll module must be registered');
    assert.equal(payrollMod.moduleContractTag, 'sovereign.payroll.v1');
  });

  it('never double-escapes &amp; in Firm Binder or CPA Schedules card titles', () => {
    const dir = mkdtempSync(join(tmpdir(), 'sov-r1-escape-'));
    try {
      const booksPath = join(dir, 'pelican.sqlite');
      const books = Books.create(booksPath, { name: 'Pelican Marine Repair LLC' });
      const session = createWorkspaceSession(dir, booksPath, dir);
      const firmHtml = renderFirmScreen(session, books);
      const schedHtml = renderSchedulesCard();
      assert.equal(firmHtml.includes('&amp;amp;'), false, 'Firm HTML must not contain double-escaped &amp;amp;');
      assert.equal(schedHtml.includes('&amp;amp;'), false, 'Schedules HTML must not contain double-escaped &amp;amp;');
      assert.ok(firmHtml.includes('Team &amp; Payroll (W-2 &amp; 1099)'));
      assert.ok(firmHtml.includes('Job &amp; Cost Accounting (sovereign.time-billing.v1)'));
      assert.ok(schedHtml.includes('CPA Schedules &amp; Workpapers'));
      books.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('gates the Sovereign Tax Prep card on /firm via the tax-prep module toggle', () => {
    const dir = mkdtempSync(join(tmpdir(), 'sov-r1-taxprep-'));
    try {
      const booksPath = join(dir, 'pelican.sqlite');
      const books = Books.create(booksPath, { name: 'Pelican Marine Repair LLC' });
      const session = createWorkspaceSession(dir, booksPath, dir);
      const htmlEnabled = renderFirmScreen(session, books);
      assert.ok(htmlEnabled.includes('data-testid="tax-prep-card"'), 'tax-prep card must render when enabled');

      setModuleEnabled(dir, 'tax-prep', false);
      const htmlDisabled = renderFirmScreen(session, books);
      assert.equal(htmlDisabled.includes('data-testid="tax-prep-card"'), false, 'tax-prep card must hide when disabled');

      setModuleEnabled(dir, 'tax-prep', true);
      const htmlReEnabled = renderFirmScreen(session, books);
      assert.ok(htmlReEnabled.includes('data-testid="tax-prep-card"'), 'tax-prep card must reappear when re-enabled');
      books.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('reads the active tax year selector instead of hardcoding year=2026 for 941 worksheets', () => {
    assert.equal(JS_PART_PAYROLL_MIGRATIONS.includes('year=2026'), false);
    assert.ok(JS_PART_PAYROLL_MIGRATIONS.includes('ctx-tax-year-select'));
  });
});
