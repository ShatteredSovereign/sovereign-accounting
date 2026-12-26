import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { Books } from '../../src/core/books.ts';
import {
  BUNDLED_TERMS_TEXT,
  TERMS_VERSION,
  checkTermsStatus,
  computeTermsHash,
  createPreFilingAttestation,
  evaluateIrc7216Warning,
  recordTermsAcceptance,
  verifyPreFilingAttestation,
  verifyTermsRecordIntegrity,
} from '../../src/compliance/index.ts';
import {
  BUILTIN_MODULES,
  SOVEREIGN_MODULE_CONTRACT,
  SuiteContextBus,
  assertInsideRoot,
  ensureSafeDir,
  getModuleManifest,
  isModuleId,
  listModulesWithState,
  loadModuleRegistryState,
  readBoundedUtf8,
  setModuleEnabled,
  validateTaxYear,
} from '../../src/modules/index.ts';
import { loadAiSettings, runDeterministicToolChat, saveAiSettings } from '../../src/suite/ai-settings.ts';

function makeTempDir(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

describe('Unified Suite Shell & Module Contract (sovereign.module.v1)', () => {
  it('lists all bolted-in modules including fixed-assets and tax-prep', () => {
    const dir = makeTempDir('sov-mod-');
    try {
      const mods = listModulesWithState(dir);
      assert.equal(mods.length, BUILTIN_MODULES.length);
      for (const m of mods) {
        assert.equal(m.contract, SOVEREIGN_MODULE_CONTRACT);
      }
      assert.ok(mods.some((m) => m.id === 'fixed-assets' && m.moduleContractTag === 'sovereign.fixed-assets.v1'));
      assert.ok(mods.some((m) => m.id === 'tax-prep' && m.moduleContractTag === 'sovereign.tax-prep.v1'));
      assert.equal(isModuleId('tax-prep'), true);
      assert.equal(isModuleId('unknown-mod'), false);
      assert.equal(getModuleManifest('fixed-assets').name, 'Fixed Assets');
      assert.throws(() => getModuleManifest('bogus' as 'fixed-assets'));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('proves zero data loss across OFF -> restart -> ON non-destructive toggle cycles', () => {
    const dir = makeTempDir('sov-nondestructive-');
    try {
      const booksPath = join(dir, 'books.sqlite');
      const books = Books.create(booksPath, { name: 'Toggle Persistence LLC' });
      books.addActor({ handle: 'owner', kind: 'human', displayName: 'Owner' }, 'system');
      books.addAccount({ number: '1000', name: 'Cash', class: 'A' }, 'owner');
      books.addAccount({ number: '4000', name: 'Revenue', class: 'R' }, 'owner');
      const srcFile = join(dir, 'deposit.txt');
      writeFileSync(srcFile, 'deposit 2500', 'utf8');
      const src = books.addSource({ path: srcFile, mediaType: 'text/plain' }, 'owner');
      const prop = books.propose(
        {
          date: '2026-01-15',
          memo: 'Initial deposit',
          cites: [{ source: src.displayNo }],
          lines: [
            { account: '1000', amountCents: 250000n },
            { account: '4000', amountCents: -250000n },
          ],
        },
        'owner',
      );
      const subj = books.subject(`proposal:${prop.id}`);
      books.sign({ subject: subj.ref, role: 'approver', statement: 'Approved', contentHash: subj.contentHash }, 'owner');
      books.post(prop.id, 'owner');
      const beforeHash = books.status().head.hash;
      const beforeEntries = books.status().entries;
      books.close();

      // Toggle optional modules OFF
      setModuleEnabled(dir, 'local-payroll', false);
      setModuleEnabled(dir, 'fixed-assets', false);
      setModuleEnabled(dir, 'time-billing', false);
      setModuleEnabled(dir, 'tax-prep', false);
      assert.throws(() => setModuleEnabled(dir, 'core-accounting', false));

      // Simulate restart: reload state & reopen SQLite books fresh
      const reloadedOff = loadModuleRegistryState(dir);
      assert.equal(reloadedOff.enabled['local-payroll'], false);
      assert.equal(reloadedOff.enabled['fixed-assets'], false);
      assert.equal(reloadedOff.enabled['tax-prep'], false);
      assert.equal(reloadedOff.enabled['core-accounting'], true);

      const booksWhileOff = Books.open(booksPath);
      assert.equal(booksWhileOff.status().entries, beforeEntries);
      assert.equal(booksWhileOff.status().head.hash, beforeHash);
      assert.equal(booksWhileOff.verify().ok, true);
      booksWhileOff.close();

      // Toggle modules back ON and confirm full restoration
      setModuleEnabled(dir, 'local-payroll', true);
      setModuleEnabled(dir, 'fixed-assets', true);
      setModuleEnabled(dir, 'tax-prep', true);
      const reloadedOn = loadModuleRegistryState(dir);
      assert.equal(reloadedOn.enabled['local-payroll'], true);
      assert.equal(reloadedOn.enabled['fixed-assets'], true);
      assert.equal(reloadedOn.enabled['tax-prep'], true);

      const booksAfterOn = Books.open(booksPath);
      assert.equal(booksAfterOn.status().entries, beforeEntries);
      assert.equal(booksAfterOn.status().head.hash, beforeHash);
      booksAfterOn.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('broadcasts company, tax year, and seat updates over SuiteContextBus', () => {
    const bus = new SuiteContextBus({ taxYear: 2025 });
    const seen: string[] = [];
    const unsub = bus.subscribe((s) => {
      seen.push(`${s.activeCompanyId ?? 'none'}:${s.taxYear}:${s.activeSeatRole}`);
    });
    bus.update({ activeCompanyId: 'acme', activeCompanyName: 'Acme Corp', taxYear: 2026, activeSeatRole: 'partner' });
    unsub();
    bus.update({ taxYear: 2024 });
    assert.deepEqual(seen, ['acme:2026:partner']);
    assert.equal(bus.getState().taxYear, 2024);
    assert.throws(() => validateTaxYear(1800));
    assert.throws(() => validateTaxYear(Number.NaN));
  });

  it('enforces symlink rejection, path containment, and bounded reads in fs-atomic', () => {
    const dir = makeTempDir('sov-fs-');
    try {
      const real = ensureSafeDir(dir);
      const okFile = join(real, 'ok.txt');
      writeFileSync(okFile, 'hello', 'utf8');
      assert.equal(readBoundedUtf8(okFile, 64), 'hello');
      assert.throws(() => readBoundedUtf8(okFile, 2));
      assert.throws(() => assertInsideRoot(real, '../escape.txt'));
      const sym = join(real, 'link.txt');
      symlinkSync(okFile, sym);
      assert.throws(() => readBoundedUtf8(sym, 64));
      assert.throws(() => ensureSafeDir(sym));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('Decoupled Terms Clickwrap, Pre-Filing Attestation & IRC § 7216 Guardrails', () => {
  it('passes normal app updates with zero nag and triggers re-acceptance when Terms text changes', () => {
    const dir = makeTempDir('sov-terms-');
    try {
      const initial = checkTermsStatus(dir);
      assert.equal(initial.accepted, false);
      assert.equal(initial.reason, 'not-accepted');
      assert.throws(() => recordTermsAcceptance(dir, { acceptedBy: '   ', appVersion: '0.1.0' }));

      const rec = recordTermsAcceptance(dir, {
        acceptedBy: 'Tyler Tolbert',
        firmName: 'Infinite Systems LLC',
        appVersion: '0.1.0',
      });
      assert.equal(rec.termsVersion, TERMS_VERSION);
      assert.equal(verifyTermsRecordIntegrity(rec), true);

      // Normal code update (same Terms text, newer app version) -> passes straight through!
      const afterCodeUpdate = checkTermsStatus(dir);
      assert.equal(afterCodeUpdate.accepted, true);
      assert.equal(afterCodeUpdate.requiresReacceptance, false);
      assert.equal(afterCodeUpdate.reason, 'accepted');

      // Terms text changes by even one word -> requires re-acceptance!
      const afterTermsChange = checkTermsStatus(dir, {
        termsVersion: '2027-01-01.1',
        termsText: `${BUNDLED_TERMS_TEXT}\n5. Additional clause.`,
      });
      assert.equal(afterTermsChange.accepted, false);
      assert.equal(afterTermsChange.requiresReacceptance, true);
      assert.equal(afterTermsChange.reason, 'terms-hash-changed');
      assert.notEqual(computeTermsHash('a'), computeTermsHash('b'));

      // Tampering with acceptance file on disk fails closed
      const p = join(dir, '.sovereign', 'terms-acceptance.json');
      const tampered = JSON.parse(readFileSync(p, 'utf8')) as Record<string, string>;
      tampered['acceptedBy'] = 'Forged Name';
      writeFileSync(p, JSON.stringify(tampered), 'utf8');
      const afterTamper = checkTermsStatus(dir);
      assert.equal(afterTamper.accepted, false);
      assert.equal(afterTamper.reason, 'record-tampered');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('seals pre-filing attestations and evaluates IRC § 7216 cloud BYOK warnings', () => {
    assert.throws(() => createPreFilingAttestation({ verifiedBy: 'CPA', role: 'partner', exportFormat: 'tax-handoff', acknowledged: false }));
    assert.throws(() => createPreFilingAttestation({ verifiedBy: '   ', role: 'partner', exportFormat: 'tax-handoff', acknowledged: true }));

    const att = createPreFilingAttestation({ verifiedBy: 'Jane CPA', role: 'partner', exportFormat: 'tax-handoff', acknowledged: true });
    assert.equal(verifyPreFilingAttestation(att), true);
    assert.equal(verifyPreFilingAttestation({ ...att, verifiedBy: 'Tampered' }), false);

    assert.equal(evaluateIrc7216Warning('deterministic', '').requiresWarning, false);
    assert.equal(evaluateIrc7216Warning('ollama', 'http://127.0.0.1:11434').requiresWarning, false);
    assert.equal(evaluateIrc7216Warning('openai-compatible', 'https://api.openai.com/v1').requiresWarning, true);
    assert.equal(evaluateIrc7216Warning('anthropic', 'not-a-valid-url').requiresWarning, true);
  });

  it('enforces IRC § 7216 acknowledgment in AI settings and runs offline deterministic tool chat', () => {
    const dir = makeTempDir('sov-ai-');
    try {
      const def = loadAiSettings(dir);
      assert.equal(def.provider, 'deterministic');
      assert.equal(def.irc7216.requiresWarning, false);

      // Remote BYOK rejected without IRC § 7216 acknowledgment
      assert.throws(() => saveAiSettings(dir, { provider: 'openai-compatible', endpointUrl: 'https://api.openai.com/v1', irc7216Acknowledged: false }));
      assert.throws(() => saveAiSettings(dir, { provider: 'invalid' as 'deterministic' }));

      // Loopback Ollama succeeds with zero warning
      const local = saveAiSettings(dir, { provider: 'ollama', endpointUrl: 'http://127.0.0.1:11434', model: 'llama3.2' });
      assert.equal(local.irc7216.requiresWarning, false);

      // Remote BYOK succeeds once acknowledged
      const remote = saveAiSettings(dir, { provider: 'anthropic', endpointUrl: 'https://api.anthropic.com/v1', irc7216Acknowledged: true });
      assert.equal(remote.irc7216.requiresWarning, true);

      // Deterministic chat works offline with and without open books
      assert.equal(runDeterministicToolChat('list modules', { dataDir: dir, activeBooksPath: null }).toolCalled, 'modules.list');
      assert.equal(runDeterministicToolChat('status', { dataDir: dir, activeBooksPath: null }).toolCalled, 'workspace.status');

      const booksPath = join(dir, 'books.sqlite');
      const b = Books.create(booksPath, { name: 'Chat Test' });
      b.close();
      assert.equal(runDeterministicToolChat('show net income', { dataDir: dir, activeBooksPath: booksPath }).toolCalled, 'reports.incomeStatement');
      assert.equal(runDeterministicToolChat('ledger status', { dataDir: dir, activeBooksPath: booksPath }).toolCalled, 'books.status');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
