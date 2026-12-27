import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { main, type Io } from '../src/cli/main.ts';
import {
  loadEntityProfileIfPresent,
  maskEntityProfile,
  maskTaxId,
  parseEntityProfile,
  parseEntityProfileText,
  readEntityProfileFile,
  saveEntityProfile,
  serializeEntityProfile,
  writeEntityProfile,
} from '../src/profile/index.ts';

const SCHEMA = 'sovereign.entity-profile.v1';
const EIN = ['12', '3456789'].join('-');
const LAST4 = '6789';

function fixture(extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    schemaVersion: SCHEMA,
    entityId: 'ent-bayou-fab',
    legalName: 'Bayou Fabrication LLC',
    dbaName: 'Bayou Fab',
    entityType: 'single_member_llc',
    taxIds: { ein: EIN, ssnLast4: LAST4, stateIds: { LA: 'LA-998877' }, laRevenueAccount: 'LDR-1000' },
    accountingMethod: 'accrual',
    fiscalYearEnd: '12-31',
    address: { line1: '100 Main', city: 'Lake Charles', state: 'LA', postalCode: '70601', suiteNote: 'rear' },
    contacts: [{ name: 'Pat Owner' }],
    payroll: { cadence: 'weekly' },
    salesTax: { parish: 'Calcasieu' },
    taxReturn: { form: '1065' },
    updatedAt: '2026-12-01T00:00:00.000Z',
    workpapers: { binder: 'A-1' },
    ...extra,
  };
}

function capture(): { out: string[]; err: string[]; io: Io } {
  const out: string[] = [];
  const err: string[] = [];
  return {
    out,
    err,
    io: {
      out: (t) => { out.push(t); },
      err: (t) => { err.push(t); },
      interactive: false,
      prompt: () => Promise.resolve(''),
    },
  };
}

describe('sovereign.entity-profile.v1', () => {
  it('parses canonical fields, aliases, and preserves unknown keys on round-trip', () => {
    const parsed = parseEntityProfile(fixture());
    assert.equal(parsed.schemaVersion, SCHEMA);
    assert.equal(parsed.entityId, 'ent-bayou-fab');
    assert.equal(parsed.entityType, 'single_member_llc');
    assert.equal(parsed.taxIds.ein, EIN);
    const written = serializeEntityProfile(parsed);
    assert.deepEqual(written['workpapers'], { binder: 'A-1' });
    assert.equal((written['address'] as { suiteNote?: string }).suiteNote, 'rear');
    const aliased = parseEntityProfile({
      schema: SCHEMA,
      legalName: 'Alias Co',
      companyId: 'co-1',
      entityType: 'smllc',
      ein: EIN.replace('-', ''),
    });
    assert.equal(aliased.entityId, 'co-1');
    assert.equal(aliased.entityType, 'single_member_llc');
    assert.equal(aliased.taxIds.ein, EIN);
  });

  it('masks EIN and SSN last-4 without leaking raw tax IDs', () => {
    assert.equal(maskTaxId(''), '');
    assert.equal(maskTaxId(EIN), 'XX-XXX6789');
    assert.equal(maskTaxId(EIN.replace('-', '')), 'XX-XXX6789');
    assert.equal(maskTaxId(LAST4), '***-**-6789');
    assert.equal(maskTaxId(['123', '45', '6789'].join('-')), '***-**-6789');
    assert.equal(maskTaxId('LA-998877'), '****8877');
    assert.equal(maskTaxId('12'), '****XXXX');
    const sparse = parseEntityProfile({
      schemaVersion: SCHEMA,
      legalName: 'Sparse Co',
      taxIds: { stateIds: 'nope', extra: 1 },
      ein: EIN,
      address: '100 Main',
      fiscalYearEnd: '2026-06-30',
      entityName: 'ignored',
    });
    const maskedSparse = maskEntityProfile({ ...sparse, tin: EIN, ssn: LAST4, taxIds: { stateIds: { LA: 1 as unknown as string } } });
    assert.equal(maskedSparse.taxIds.stateIds?.['LA'], '****');
    assert.equal(typeof maskedSparse['tin'], 'string');
    const masked = maskEntityProfile(parseEntityProfile(fixture()));
    const text = JSON.stringify(masked);
    assert.equal(text.includes(EIN), false);
    assert.equal(masked.taxIds.ein, 'XX-XXX6789');
    assert.equal(masked.taxIds.ssnLast4, '***-**-6789');
  });

  it('writes atomically, round-trips, and wraps unsafe filesystem targets', () => {
    const dir = mkdtempSync(join(tmpdir(), 'sa-profile-'));
    try {
      const path = join(dir, 'entity-profile.json');
      saveEntityProfile(path, fixture());
      const loaded = readEntityProfileFile(path);
      assert.equal(loaded.legalName, 'Bayou Fabrication LLC');
      const disk = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;
      assert.deepEqual(disk['payroll'], { cadence: 'weekly' });
      const missingParent = join(dir, 'no-such', 'entity-profile.json');
      assert.throws(() => writeEntityProfile(missingParent, loaded), /Could not write entity-profile/);
      const fileParent = join(dir, 'not-a-dir');
      writeFileSync(fileParent, 'x');
      assert.throws(() => writeEntityProfile(join(fileParent, 'entity-profile.json'), loaded), /Could not write entity-profile/);
      const link = join(dir, 'link.json');
      symlinkSync(path, link);
      assert.throws(() => writeEntityProfile(link, loaded), /Could not write entity-profile/);
      assert.throws(() => readEntityProfileFile(link), /symlink/);
      const nested = join(dir, 'sub');
      mkdirSync(nested);
      writeEntityProfile(join(nested, 'entity-profile.json'), loaded);
      assert.equal(loadEntityProfileIfPresent(dir)?.entityId, 'ent-bayou-fab');
      assert.equal(loadEntityProfileIfPresent(join(dir, 'empty-missing')), null);
      assert.throws(() => parseEntityProfileText('{'), /not valid JSON/);
      assert.throws(() => parseEntityProfileText('x'.repeat(70_000)), /exceeds/);
      const asDir = join(dir, 'as-dir');
      mkdirSync(asDir);
      assert.throws(() => readEntityProfileFile(asDir), /not a regular file/);
      const huge = join(dir, 'huge.json');
      writeFileSync(huge, 'x'.repeat(70_000));
      assert.throws(() => readEntityProfileFile(huge), /exceeds/);
      assert.throws(() => readEntityProfileFile(join(dir, 'missing.json')), /not found/);
      assert.throws(() => writeEntityProfile(asDir, loaded), /Could not write entity-profile/);
      if (process.platform !== 'win32' && process.getuid?.() !== 0) {
        const locked = join(dir, 'locked');
        mkdirSync(locked);
        chmodSync(locked, 0o555);
        try {
          assert.throws(() => writeEntityProfile(join(locked, 'entity-profile.json'), loaded), /Could not write entity-profile/);
        } finally {
          chmodSync(locked, 0o755);
        }
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('fails closed on hostile profile documents', () => {
    assert.throws(() => parseEntityProfile(null));
    assert.throws(() => parseEntityProfile({ legalName: 'X' }));
    assert.throws(() => parseEntityProfile({ schemaVersion: SCHEMA, legalName: 'X', entityType: 'not-a-type' }));
    assert.throws(() => parseEntityProfile({ schemaVersion: SCHEMA, legalName: 'X', accountingMethod: 'weird' }));
    assert.throws(() => parseEntityProfile({ schemaVersion: SCHEMA, legalName: 'X', fiscalYearEnd: '13-40' }));
    assert.throws(
      () => parseEntityProfile(JSON.parse(`{"schemaVersion":"${SCHEMA}","legalName":"X","__proto__":{"polluted":true}}`) as unknown),
    );
    assert.throws(() => parseEntityProfile({ schema: SCHEMA, schemaVersion: 'other', legalName: 'X' }));
    assert.throws(() => parseEntityProfile({ schemaVersion: SCHEMA, legalName: 'X', taxIds: { ein: 'bad' } }));
    assert.throws(() => parseEntityProfile({ schemaVersion: SCHEMA, legalName: 'X', address: 12 }));
    assert.throws(() => parseEntityProfile({ schemaVersion: SCHEMA, legalName: 'X', entityId: 'bad id' }));
    assert.throws(() => parseEntityProfile({ schemaVersion: SCHEMA, legalName: 'X', taxIds: { ssnLast4: '12' } }));
    assert.throws(() => parseEntityProfile({ schemaVersion: SCHEMA, legalName: 12 }));
    const generated = parseEntityProfile({ schemaVersion: SCHEMA, legalName: '!!!', dba: 'Shop', accountingBasis: 'cash', tin: EIN.replace('-', '') });
    assert.equal(generated.entityId, 'entity');
    assert.equal(generated.dbaName, 'Shop');
    assert.equal(generated.accountingMethod, 'cash');
  });

  it('CLI show prints a masked profile', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'sa-profile-cli-'));
    try {
      const path = join(dir, 'entity-profile.json');
      saveEntityProfile(path, fixture());
      const shown = capture();
      assert.equal(await main(['entity-profile', 'show', '--file', path, '--json'], shown.io), 0);
      const text = shown.out.join('\n');
      assert.equal(text.includes(EIN), false);
      assert.match(text, /XX-XXX6789/);
      const dest = join(dir, 'copy.json');
      const written = capture();
      assert.equal(await main(['entity-profile', 'write', '--file', dest, '--from', path, '--json'], written.io), 0);
      assert.equal(readEntityProfileFile(dest).entityId, 'ent-bayou-fab');
      const positional = capture();
      assert.equal(await main(['entity-profile', path], positional.io), 0);
      const outWrite = capture();
      const dest2 = join(dir, 'copy2.json');
      assert.equal(await main(['entity-profile', 'write', '--out', dest2, '--from', path], outWrite.io), 0);
      assert.match(outWrite.out.join('\n'), /Wrote entity-profile/);
      const missing = capture();
      assert.equal(await main(['entity-profile', 'show', '--json'], missing.io), 2);
      const textShow = capture();
      assert.equal(await main(['entity-profile', 'show', '--file', path], textShow.io), 0);
      assert.equal(textShow.out.join('\n').includes(EIN), false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
