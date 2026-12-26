import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import {
  addExternalAlias,
  addRelationshipLink,
  endDateRelationship,
  findClientByAlias,
  findClientByNumber,
  getConsolidatedGroupForTaxYear,
  getHouseholdForTaxYear,
  isStandaloneTaxpayer,
  listClients,
  matchArchiveFolders,
  registerClient,
  updateClientNumber,
} from '../../src/client-graph/index.ts';

const dirs: string[] = [];
function tempDir(prefix: string): string {
  const d = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(d);
  return d;
}

afterEach(() => {
  while (dirs.length > 0) {
    const d = dirs.pop();
    if (d) rmSync(d, { recursive: true, force: true });
  }
});

describe('src/client-graph flexible client numbering & relationship graph', () => {
  it('supports flexible client numbers, immutable UUIDs, external aliases, and duplicate collision checks', () => {
    const dataDir = tempDir('sa-cg-');
    const parents = registerClient(dataDir, {
      clientNumber: '1234',
      displayName: 'Smith Family',
      entityKind: 'individual',
      externalAliases: [{ system: 'prosystem', externalId: 'PS-1234' }],
    });
    const child = registerClient(dataDir, {
      clientNumber: '1234a',
      displayName: 'Alex Smith',
      entityKind: 'individual',
    });

    // Case-insensitive duplicate clientNumber rejected
    assert.throws(
      () => registerClient(dataDir, { clientNumber: '1234A', displayName: 'Dup', entityKind: 'individual' }),
      /conflicts/,
    );

    // Renaming visible client number preserves immutable UUID
    const renamed = updateClientNumber(dataDir, child.uuid, '1234-A');
    assert.equal(renamed.uuid, child.uuid);
    assert.equal(findClientByNumber(dataDir, '1234-a')?.uuid, child.uuid);

    // External aliases
    addExternalAlias(dataDir, child.uuid, { system: 'ultratax', externalId: 'UT-9001', label: '2025 import' });
    assert.equal(findClientByAlias(dataDir, 'prosystem', 'ps-1234')?.uuid, parents.uuid);
    assert.equal(findClientByAlias(dataDir, 'ultratax', 'UT-9001')?.uuid, child.uuid);
    assert.throws(
      () => addExternalAlias(dataDir, child.uuid, { system: 'ultratax', externalId: 'ut-9001' }),
      /already attached/,
    );
    assert.equal(listClients(dataDir).length, 2);
    assert.equal(findClientByNumber(dataDir, 'NOPE'), null);
    assert.equal(findClientByAlias(dataDir, 'drake', 'NOPE'), null);
    assert.throws(() => registerClient(dataDir, { clientNumber: 'bad number!', displayName: 'X', entityKind: 'individual' }), /invalid clientNumber/);
    assert.throws(() => registerClient(dataDir, { clientNumber: '2000', displayName: '   ', entityKind: 'individual' }), /displayName/);
    assert.throws(() => registerClient(dataDir, { clientNumber: '2000', displayName: 'X', entityKind: 'bogus' as 'individual' }), /entityKind/);
    assert.throws(() => registerClient(dataDir, { clientNumber: '2000', displayName: 'X', entityKind: 'individual', externalAliases: [{ system: 'bogus' as 'drake', externalId: '1' }] }), /alias system/);
    assert.throws(() => registerClient(dataDir, { clientNumber: '2000', displayName: 'X', entityKind: 'individual', externalAliases: [{ system: 'drake', externalId: '  ' }] }), /externalId/);
    assert.throws(() => updateClientNumber(dataDir, 'missing-uuid', '2001'), /not found/);
    assert.throws(() => addExternalAlias(dataDir, 'missing-uuid', { system: 'drake', externalId: '1' }), /not found/);
  });

  it('merges dependents into parent household during dependent years and unmerges cleanly when end-dated', () => {
    const dataDir = tempDir('sa-cg-hh-');
    const parents = registerClient(dataDir, { clientNumber: '1234', displayName: 'Smith Parents', entityKind: 'individual' });
    const kid1 = registerClient(dataDir, { clientNumber: '1234a', displayName: 'Kid One', entityKind: 'individual' });
    const kid2 = registerClient(dataDir, { clientNumber: '1234b', displayName: 'Kid Two', entityKind: 'individual' });

    const link1 = addRelationshipLink(dataDir, {
      fromClientUuid: kid1.uuid,
      toClientUuid: parents.uuid,
      kind: 'dependent_of',
      effectiveFromYear: 2018,
      effectiveToYear: null,
      notes: 'Claimed as dependent',
    });
    addRelationshipLink(dataDir, {
      fromClientUuid: parents.uuid,
      toClientUuid: kid2.uuid,
      kind: 'parent_of',
      effectiveFromYear: 2020,
      effectiveToYear: null,
    });

    // Kid 1 ages out after TY 2025 -> end-date link
    endDateRelationship(dataDir, link1.id, 2025);

    const hh2025 = getHouseholdForTaxYear(dataDir, parents.uuid, 2025);
    assert.equal(hh2025.dependents.length, 2);
    assert.equal(isStandaloneTaxpayer(dataDir, kid1.uuid, 2025), false);

    // TY 2026: kid1 is now standalone while prior years stay intact!
    const hh2026 = getHouseholdForTaxYear(dataDir, parents.uuid, 2026);
    assert.equal(hh2026.dependents.length, 1);
    assert.equal(hh2026.dependents[0]?.uuid, kid2.uuid);
    assert.equal(isStandaloneTaxpayer(dataDir, kid1.uuid, 2026), true);
    assert.equal(isStandaloneTaxpayer(dataDir, kid2.uuid, 2026), false);
  });

  it('computes multi-tiered consolidated ownership / K-1 flow-through and rejects cycles & >100% ownership', () => {
    const dataDir = tempDir('sa-cg-biz-');
    const top = registerClient(dataDir, { clientNumber: '5000', displayName: 'Apex Holdings', entityKind: 'corporation' });
    const mid = registerClient(dataDir, { clientNumber: '5000-01', displayName: 'Bayou Logistics LLC', entityKind: 'llc' });
    const sub = registerClient(dataDir, { clientNumber: '5000-02', displayName: 'Gulf Marine Ops LP', entityKind: 'partnership' });
    const otherOwner = registerClient(dataDir, { clientNumber: '5001', displayName: 'Minority Partner', entityKind: 'individual' });

    addRelationshipLink(dataDir, {
      fromClientUuid: top.uuid,
      toClientUuid: mid.uuid,
      kind: 'parent_company',
      effectiveFromYear: 2022,
      ownershipPct: 80,
    });
    addRelationshipLink(dataDir, {
      fromClientUuid: sub.uuid,
      toClientUuid: mid.uuid,
      kind: 'subsidiary',
      effectiveFromYear: 2023,
      ownershipPct: 50,
    });
    addRelationshipLink(dataDir, {
      fromClientUuid: otherOwner.uuid,
      toClientUuid: mid.uuid,
      kind: 'partner_owner',
      effectiveFromYear: 2022,
      ownershipPct: 20,
    });

    const group = getConsolidatedGroupForTaxYear(dataDir, top.uuid, 2026);
    assert.equal(group.entities.length, 3);
    assert.equal(group.edges.length, 2);
    assert.equal(group.effectiveOwnershipByUuid[mid.uuid], 80);
    assert.equal(group.effectiveOwnershipByUuid[sub.uuid], 40);

    // Cycle detection: sub -> top MUST fail
    assert.throws(
      () =>
        addRelationshipLink(dataDir, {
          fromClientUuid: sub.uuid,
          toClientUuid: top.uuid,
          kind: 'parent_company',
          effectiveFromYear: 2024,
          ownershipPct: 10,
        }),
      /cycle detected/,
    );

    // Ownership > 100% in overlapping tax year MUST fail (mid already has 80 + 20 = 100%)
    assert.throws(
      () =>
        addRelationshipLink(dataDir, {
          fromClientUuid: otherOwner.uuid,
          toClientUuid: mid.uuid,
          kind: 'partner_owner',
          effectiveFromYear: 2024,
          ownershipPct: 1,
        }),
      /exceeds 100%/,
    );

    // Self-link & invalid numeric caps rejected
    assert.throws(
      () => addRelationshipLink(dataDir, { fromClientUuid: top.uuid, toClientUuid: top.uuid, kind: 'parent_company', effectiveFromYear: 2024, ownershipPct: 50 }),
      /itself/,
    );
    assert.throws(
      () => addRelationshipLink(dataDir, { fromClientUuid: top.uuid, toClientUuid: sub.uuid, kind: 'parent_company', effectiveFromYear: 2024, ownershipPct: Number.NaN }),
      /finite ownershipPct/,
    );
    assert.throws(
      () => addRelationshipLink(dataDir, { fromClientUuid: top.uuid, toClientUuid: sub.uuid, kind: 'bogus' as 'parent_company', effectiveFromYear: 2024 }),
      /invalid relationship kind/,
    );
    assert.throws(
      () => addRelationshipLink(dataDir, { fromClientUuid: 'missing', toClientUuid: sub.uuid, kind: 'parent_of', effectiveFromYear: 2024 }),
      /fromClientUuid not found/,
    );
    assert.throws(
      () => addRelationshipLink(dataDir, { fromClientUuid: top.uuid, toClientUuid: 'missing', kind: 'parent_of', effectiveFromYear: 2024 }),
      /toClientUuid not found/,
    );
    assert.throws(
      () => addRelationshipLink(dataDir, { fromClientUuid: top.uuid, toClientUuid: sub.uuid, kind: 'parent_of', effectiveFromYear: 2025, effectiveToYear: 2020 }),
      /cannot precede/,
    );
    assert.throws(() => endDateRelationship(dataDir, 'missing-link', 2025), /not found/);
    assert.throws(() => getHouseholdForTaxYear(dataDir, 'missing-parent', 2025), /not found/);
    assert.throws(() => isStandaloneTaxpayer(dataDir, 'missing-client', 2025), /not found/);
    assert.throws(() => getConsolidatedGroupForTaxYear(dataDir, 'missing-root', 2025), /not found/);
    assert.throws(() => getHouseholdForTaxYear(dataDir, top.uuid, 1800), /integer year/);
  });

  it('matches legacy archive folders cleanly and flags ambiguous or unmatched folders without silent guessing', () => {
    const dataDir = tempDir('sa-cg-match-');
    const c1 = registerClient(dataDir, {
      clientNumber: '1234',
      displayName: 'Smith Family',
      entityKind: 'individual',
      externalAliases: [{ system: 'drake', externalId: 'DRK900' }],
    });
    const c2 = registerClient(dataDir, {
      clientNumber: '1234a',
      displayName: 'Alex Smith',
      entityKind: 'individual',
    });

    const preview = matchArchiveFolders(
      [c1, c2],
      ['1234 - Smith', 'Smith_1234a_2025', 'DRK900 Archive', '1234 and 1234a combined', 'Random Misc Folder'],
      { customPattern: '^([0-9]{4}[a-z]?)\\s+-' },
    );

    assert.equal(preview.matched.length, 3);
    assert.equal(preview.matched[0]?.clientUuid, c1.uuid);
    assert.equal(preview.matched[0]?.matchedOn, 'customPattern');
    assert.equal(preview.matched[1]?.clientUuid, c2.uuid);
    assert.equal(preview.matched[2]?.matchedOn, 'externalAlias');

    assert.equal(preview.ambiguous.length, 1);
    assert.equal(preview.ambiguous[0]?.folderName, '1234 and 1234a combined');
    assert.equal(preview.unmatched.length, 1);
    assert.equal(preview.unmatched[0], 'Random Misc Folder');

    // ReDoS custom pattern rejected (FM-013)
    assert.throws(() => matchArchiveFolders([c1], ['1234'], { customPattern: ['(', 'a+', ')+'].join('') }), /nested quantifier/);
  });
});
