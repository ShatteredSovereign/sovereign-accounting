import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import {
  DEFAULT_MONTHLY_CLOSE_LAYOUT,
  buildPopoutUrl,
  createDefaultWorkspaceState,
  loadWorkspaceState,
  parsePopoutParams,
  resolveWorkspaceConfig,
  saveCustomReport,
  saveMemorizedGroup,
  saveWorkspaceLayout,
  searchCommandPalette,
  upsertAccountantProfile,
  upsertClientOverride,
  validateDrillDownEvent,
} from '../src/workspace/index.ts';

function withTempDir(fn: (dir: string) => void): void {
  const dir = mkdtempSync(join(tmpdir(), 'sa-ws-r6-'));
  try {
    fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe('Round 6: Multi-Monitor Workspace, 3-Layer Customization & Ctrl+K Palette', () => {
  it('resolves 3-layer customization: Firm -> Accountant (follows user) -> Client (follows client)', () => {
    withTempDir((dir) => {
      // Layer 2: Accountant A prefers pin mode and custom layout
      upsertAccountantProfile(dir, {
        seatId: 'seat-alice',
        defaultMode: 'pin',
        favoriteViews: ['gl', 'balance-sheet'],
        layouts: [
          {
            layoutId: 'alice-review',
            name: 'Alice Review Layout',
            description: 'Dual screen',
            windows: [{ windowId: 'w1', view: 'gl', mode: 'pin', title: 'GL' }],
            createdAt: '2026-12-26T00:00:00.000Z',
          },
        ],
        updatedAt: '2026-12-26T00:00:00.000Z',
      });

      // Layer 3: Client ConstructionCo overrides basis=cash and binderPreset=year_end_review
      upsertClientOverride(dir, {
        clientId: 'client-const',
        basis: 'cash',
        binderPreset: 'year_end_review',
        customReports: [],
        memorizedGroups: [],
        updatedAt: '2026-12-26T00:00:00.000Z',
      });

      // Firm-wide custom report + Client-specific custom report
      saveCustomReport(dir, {
        reportId: 'firm-tb',
        name: 'Firm Standard TB',
        view: 'trial-balance',
        scope: 'firm',
        basis: 'accrual',
        comparativePriorPeriod: true,
        createdAt: '2026-12-26T00:00:00.000Z',
      });
      saveCustomReport(dir, {
        reportId: 'const-wip-pnl',
        name: 'Construction WIP P&L',
        view: 'pnl',
        scope: 'client',
        clientId: 'client-const',
        basis: 'cash',
        comparativePriorPeriod: true,
        accountFilter: '4000',
        createdAt: '2026-12-26T00:00:00.000Z',
      });

      saveMemorizedGroup(dir, {
        groupId: 'grp-firm',
        name: 'Firm Monthly Pack',
        scope: 'firm',
        reportIds: ['firm-tb'],
        createdAt: '2026-12-26T00:00:00.000Z',
      });
      saveMemorizedGroup(dir, {
        groupId: 'grp-const',
        name: 'Construction Close Pack',
        scope: 'client',
        clientId: 'client-const',
        reportIds: ['const-wip-pnl'],
        createdAt: '2026-12-26T00:00:00.000Z',
      });

      saveWorkspaceLayout(dir, null, {
        ...DEFAULT_MONTHLY_CLOSE_LAYOUT,
        layoutId: 'firm-tax-pack',
        name: 'Firm Tax Pack Layout',
      });
      saveWorkspaceLayout(dir, 'seat-bob', {
        ...DEFAULT_MONTHLY_CLOSE_LAYOUT,
        layoutId: 'bob-layout',
        name: 'Bob Layout',
      });

      const state = loadWorkspaceState(dir);
      // Alice opening ConstructionCo gets Alice's mode/favorites/layouts + ConstructionCo's basis/preset/custom reports
      const aliceOnConst = resolveWorkspaceConfig(state, 'seat-alice', 'client-const');
      assert.equal(aliceOnConst.defaultMode, 'pin');
      assert.deepEqual(aliceOnConst.favoriteViews, ['gl', 'balance-sheet']);
      assert.equal(aliceOnConst.basis, 'cash');
      assert.equal(aliceOnConst.binderPreset, 'year_end_review');
      assert.ok(aliceOnConst.layouts.some((l) => l.layoutId === 'alice-review'));
      assert.ok(aliceOnConst.layouts.some((l) => l.layoutId === 'firm-tax-pack'));
      assert.equal(aliceOnConst.customReports.length, 2);
      assert.equal(aliceOnConst.memorizedGroups.length, 2);

      // Bob opening ConstructionCo gets Firm default mode (follow) + Bob's layout + ConstructionCo's cash basis
      const bobOnConst = resolveWorkspaceConfig(state, 'seat-bob', 'client-const');
      assert.equal(bobOnConst.defaultMode, 'follow');
      assert.equal(bobOnConst.basis, 'cash');
      assert.ok(bobOnConst.layouts.some((l) => l.layoutId === 'bob-layout'));
      assert.ok(!bobOnConst.layouts.some((l) => l.layoutId === 'alice-review'));

      // Alice opening another client does NOT get ConstructionCo's custom reports
      const aliceOnOther = resolveWorkspaceConfig(state, 'seat-alice', 'client-other');
      assert.equal(aliceOnOther.defaultMode, 'pin');
      assert.equal(aliceOnOther.basis, 'accrual');
      assert.equal(aliceOnOther.customReports.length, 1);
      assert.equal(aliceOnOther.customReports[0]?.reportId, 'firm-tb');
    });
  });

  it('builds and parses pop-out URLs and validates cross-window drill-down events', () => {
    const url = buildPopoutUrl('reports', 'follow', { view: 'gl', accountCode: '1000' });
    assert.equal(url, '/reports?popout=1&mode=follow&view=gl&account=1000');

    const parsed = parsePopoutParams(new URLSearchParams('popout=1&mode=pin&view=balance-sheet&account=2000'));
    assert.deepEqual(parsed, { popout: true, mode: 'pin', view: 'balance-sheet', accountCode: '2000' });

    const fallback = parsePopoutParams(new URLSearchParams('popout=0&mode=bogus&view=nope'));
    assert.deepEqual(fallback, { popout: false, mode: 'follow' });

    const valid = validateDrillDownEvent({
      kind: 'account',
      clientId: 'c1',
      accountCode: '1000',
      entryId: 'je-1',
      period: '2026-12',
      sourceWindowId: 'win-1',
    });
    assert.equal(valid.kind, 'account');
    assert.equal(valid.accountCode, '1000');

    assert.throws(() => validateDrillDownEvent(null), /plain object/);
    assert.throws(() => validateDrillDownEvent([]), /plain object/);
    assert.throws(() => validateDrillDownEvent({ kind: 'bogus', clientId: 'c1', sourceWindowId: 'w1' }), /Invalid drill-down kind/);
    assert.throws(() => validateDrillDownEvent({ kind: 'account', clientId: '', sourceWindowId: 'w1' }), /requires clientId/);

    // Prototype pollution guard (FM-014)
    const poisoned = JSON.parse('{"__proto__":{"polluted":true},"kind":"account","clientId":"c1","sourceWindowId":"w1"}') as unknown;
    assert.throws(() => validateDrillDownEvent(poisoned), /Forbidden key/);
  });

  it('strictly filters Ctrl+K Command Palette results by Client ACLs', () => {
    const results = searchCommandPalette({
      query: '',
      clients: [
        { clientId: 'vip-1', name: 'VIP Partner Return' },
        { clientId: 'std-1', name: 'Acme Bakery' },
      ],
      accounts: [{ code: '1000', name: 'Cash Checking', accountClass: 'A' }],
      customReports: [
        {
          reportId: 'r-vip',
          name: 'VIP Secret Report',
          view: 'pnl',
          scope: 'client',
          clientId: 'vip-1',
          basis: 'accrual',
          comparativePriorPeriod: false,
          createdAt: '2026-12-26T00:00:00.000Z',
        },
        {
          reportId: 'r-std',
          name: 'Acme P&L',
          view: 'pnl',
          scope: 'client',
          clientId: 'std-1',
          basis: 'accrual',
          comparativePriorPeriod: false,
          createdAt: '2026-12-26T00:00:00.000Z',
        },
      ],
      canViewClient: (cid) => cid !== 'vip-1',
    });

    assert.ok(results.some((r) => r.id === 'client-std-1'));
    assert.ok(results.some((r) => r.id === 'crep-r-std'));
    assert.ok(!results.some((r) => r.clientId === 'vip-1'));
    assert.ok(!results.some((r) => r.title.includes('VIP')));

    const helpHits = searchCommandPalette({
      query: '7216',
      clients: [],
      accounts: [],
      customReports: [],
      canViewClient: () => true,
      limit: 10,
    });
    assert.ok(helpHits.some((h) => h.kind === 'help'));
  });

  it('rejects invalid inputs and corrupt workspace-config.json', () => {
    withTempDir((dir) => {
      assert.deepEqual(loadWorkspaceState(dir), createDefaultWorkspaceState());
      assert.throws(() => upsertAccountantProfile(dir, { seatId: '', defaultMode: 'follow', favoriteViews: [], layouts: [], updatedAt: '' }));
      assert.throws(() => upsertAccountantProfile(dir, { seatId: 's1', defaultMode: 'bad' as 'follow', favoriteViews: [], layouts: [], updatedAt: '' }));
      assert.throws(() => upsertAccountantProfile(dir, { seatId: 's1', defaultMode: 'follow', favoriteViews: ['bad' as 'gl'], layouts: [], updatedAt: '' }));
      assert.throws(() => upsertClientOverride(dir, { clientId: '', customReports: [], memorizedGroups: [], updatedAt: '' }));
      assert.throws(() => upsertClientOverride(dir, { clientId: 'c1', basis: 'bad' as 'cash', customReports: [], memorizedGroups: [], updatedAt: '' }));
      assert.throws(() => saveCustomReport(dir, { reportId: '', name: 'x', view: 'gl', scope: 'firm', basis: 'accrual', comparativePriorPeriod: false, createdAt: '' }));
      assert.throws(() => saveCustomReport(dir, { reportId: 'r1', name: 'x', view: 'gl', scope: 'client', basis: 'accrual', comparativePriorPeriod: false, createdAt: '' }));
      assert.throws(() => saveMemorizedGroup(dir, { groupId: '', name: 'x', scope: 'firm', reportIds: [], createdAt: '' }));
      assert.throws(() => saveMemorizedGroup(dir, { groupId: 'g1', name: 'x', scope: 'client', reportIds: [], createdAt: '' }));
      assert.throws(() => saveWorkspaceLayout(dir, null, { layoutId: '', name: '', description: '', windows: [], createdAt: '' }));

      writeFileSync(join(dir, 'workspace-config.json'), '[]', 'utf8');
      assert.throws(() => loadWorkspaceState(dir), /Corrupt/);
      writeFileSync(join(dir, 'workspace-config.json'), '{"schemaVersion":"old"}', 'utf8');
      assert.throws(() => loadWorkspaceState(dir), /Unsupported/);
    });
  });
});
