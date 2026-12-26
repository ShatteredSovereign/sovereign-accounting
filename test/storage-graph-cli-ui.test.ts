import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { main as run } from '../src/cli/main.ts';
import type { Io } from '../src/cli/context.ts';
import { Books } from '../src/core/index.ts';
import { startSaUiServer as startUiServer } from '../src/ui/server.ts';

const dirs: string[] = [];
function tempDir(prefix: string): string {
  const d = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(d);
  return d;
}

function captureIo(): { io: Io; out: string[]; err: string[] } {
  const out: string[] = [];
  const err: string[] = [];
  const io: Io = {
    out: (s) => { out.push(s); },
    err: (s) => { err.push(s); },
    interactive: false,
    prompt: () => Promise.resolve(''),
  };
  return { io, out, err };
}

function seedBooks(dir: string): string {
  const booksPath = join(dir, 'books.sqlite');
  const books = Books.create(booksPath, { name: 'Round 4 Firm Demo' });
  try {
    books.addActor({ handle: 'owner', kind: 'human', displayName: 'Tyler' }, 'system');
    books.addAccount({ number: '1000', name: 'Cash', class: 'A' }, 'owner');
    books.addAccount({ number: '3000', name: 'Equity', class: 'E' }, 'owner');
  } finally {
    books.close();
  }
  return booksPath;
}

afterEach(() => {
  while (dirs.length > 0) {
    const d = dirs.pop();
    if (d) rmSync(d, { recursive: true, force: true });
  }
});

describe('Round 4 CLI, HTTP API, and /firm UI integration', () => {
  it('runs snapshot, workpaper, and client-graph CLI subcommands end to end', async () => {
    const root = tempDir('sa-r4-cli-');
    const booksPath = seedBooks(root);
    const dataDir = join(root, 'data');

    const c1 = captureIo();
    assert.equal(await run(['snapshot', 'create', '--books', booksPath, '--data-dir', dataDir, '--retention', '5', '--json'], c1.io), 0);
    assert.equal(await run(['snapshot', 'create', '--books', booksPath, '--data-dir', dataDir, '--retention', 'abc'], captureIo().io), 2);
    assert.equal(await run(['snapshot', 'verify', 'nonexistent-id', '--books', booksPath, '--data-dir', dataDir], captureIo().io), 1);
    const snap = JSON.parse(c1.out.join('')) as { id: string };

    const c2 = captureIo();
    assert.equal(await run(['snapshot', 'list', '--books', booksPath, '--data-dir', dataDir], c2.io), 0);
    assert.ok(c2.out.join('').includes(snap.id));

    const c3 = captureIo();
    assert.equal(await run(['snapshot', 'verify', snap.id, '--books', booksPath, '--data-dir', dataDir], c3.io), 0);

    const c4 = captureIo();
    const outDir = join(root, 'restored');
    assert.equal(await run(['snapshot', 'restore', snap.id, '--out', outDir, '--books', booksPath, '--data-dir', dataDir], c4.io), 0);

    // Workpaper CLI flow
    const srcWp = join(root, 'sched.csv');
    writeFileSync(srcWp, 'col1,col2\n1,2\n');
    assert.equal(
      await run(['workpaper', 'put', 'client-1234', '2026/sched.csv', '--file', srcWp, '--as', 'alice', '--note', 'v1', '--books', booksPath, '--data-dir', dataDir], captureIo().io),
      0,
    );
    assert.equal(
      await run(['workpaper', 'history', 'client-1234', '2026/sched.csv', '--books', booksPath, '--data-dir', dataDir], captureIo().io),
      0,
    );
    assert.equal(
      await run(['workpaper', 'delete', 'client-1234', '2026/sched.csv', '--as', 'staff', '--books', booksPath, '--data-dir', dataDir], captureIo().io),
      0,
    );
    assert.equal(
      await run(['workpaper', 'restore', 'client-1234', '2026/sched.csv', '--as', 'owner', '--role', 'owner', '--mode', 'side-by-side', '--version', '1', '--books', booksPath, '--data-dir', dataDir], captureIo().io),
      0,
    );
    assert.equal(
      await run(['workpaper', 'restore', 'client-1234', '2026/sched.csv', '--as', 'owner', '--role', 'owner', '--books', booksPath, '--data-dir', dataDir], captureIo().io),
      0,
    );

    // Client graph CLI flow
    const addParent = captureIo();
    assert.equal(await run(['client', 'add', '1234', 'Smith Family', '--kind', 'individual', '--alias', 'prosystem:PS1234', '--books', booksPath, '--data-dir', dataDir, '--json'], addParent.io), 0);
    const parent = JSON.parse(addParent.out.join('')) as { uuid: string };

    const addChild = captureIo();
    assert.equal(await run(['client', 'add', '1234a', 'Alex Smith', '--kind', 'individual', '--books', booksPath, '--data-dir', dataDir, '--json'], addChild.io), 0);
    const child = JSON.parse(addChild.out.join('')) as { uuid: string };

    assert.equal(await run(['client', 'list', '--books', booksPath, '--data-dir', dataDir], captureIo().io), 0);
    assert.equal(await run(['client', 'link', child.uuid, parent.uuid, '--kind', 'dependent_of', '--from', '2020', '--to', '2025', '--books', booksPath, '--data-dir', dataDir], captureIo().io), 0);
    assert.equal(await run(['client', 'link', child.uuid, parent.uuid, '--kind', 'dependent_of', '--books', booksPath, '--data-dir', dataDir], captureIo().io), 2);
    const biz = captureIo();
    assert.equal(await run(['client', 'add', '9000', 'HoldCo', '--kind', 'llc', '--books', booksPath, '--data-dir', dataDir, '--json'], biz.io), 0);
    const bizRec = JSON.parse(biz.out.join('')) as { uuid: string };
    assert.equal(await run(['client', 'link', parent.uuid, bizRec.uuid, '--kind', 'partner_owner', '--from', '2025', '--pct', '100', '--books', booksPath, '--data-dir', dataDir], captureIo().io), 0);
    assert.equal(await run(['client', 'household', parent.uuid, '--year', '2025', '--books', booksPath, '--data-dir', dataDir], captureIo().io), 0);
    assert.equal(await run(['client', 'consolidated', parent.uuid, '--year', '2025', '--books', booksPath, '--data-dir', dataDir], captureIo().io), 0);
  });

  it('serves Round 4 HTTP API endpoints and renders all three cards on /firm', async () => {
    const root = tempDir('sa-r4-ui-');
    const booksPath = seedBooks(root);
    const srv = await startUiServer({ booksPath, dataDir: join(root, 'ui-data'), port: 0 });
    const headers = { 'content-type': 'application/json', 'x-sovereign-csrf': srv.csrfToken };

    try {
      // 1. /firm renders all 3 cards
      const firmRes = await fetch(`${srv.url}/firm`);
      assert.equal(firmRes.status, 200);
      const html = await firmRes.text();
      assert.ok(html.includes('data-testid="backup-recovery-card"'));
      assert.ok(html.includes('data-testid="workpapers-card"'));
      assert.ok(html.includes('data-testid="client-graph-card"'));

      // 2. Snapshots API
      const createSnap = await fetch(`${srv.url}/api/backup/snapshots`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ trigger: 'manual' }),
      });
      assert.equal(createSnap.status, 200);
      const snapBody = (await createSnap.json()) as { snapshot: { id: string } };

      const listSnap = await fetch(`${srv.url}/api/backup/snapshots`);
      assert.equal(listSnap.status, 200);

      const verSnap = await fetch(`${srv.url}/api/backup/snapshots/verify`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ snapshotId: snapBody.snapshot.id }),
      });
      assert.equal(verSnap.status, 200);
      const verLatest = await fetch(`${srv.url}/api/backup/snapshots/verify`, {
        method: 'POST',
        headers,
        body: JSON.stringify({}),
      });
      assert.equal(verLatest.status, 200);
      const verBadJson = await fetch(`${srv.url}/api/backup/snapshots/verify`, { method: 'POST', headers, body: '{' });
      assert.equal(verBadJson.status, 400);
      const snapNumStr = await fetch(`${srv.url}/api/backup/snapshots`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ trigger: 'nightly', retentionLimit: '5' }),
      });
      assert.equal(snapNumStr.status, 200);

      const restoreDir = join(root, 'api-restored');
      const restSnap = await fetch(`${srv.url}/api/backup/snapshots/restore`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ snapshotId: snapBody.snapshot.id, targetDir: restoreDir }),
      });
      assert.equal(restSnap.status, 200);

      // 3. Workpapers API (including 403 for non-owner restore)
      const activeCid = srv.session.contextBus.getState().activeCompanyId || 'default-client';
      const wpWrite = await fetch(`${srv.url}/api/workpapers/write`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ clientUuid: activeCid, relativePath: '2026/tb.csv', content: 'a,b', actor: 'owner' }),
      });
      assert.equal(wpWrite.status, 200);

      const wpDel = await fetch(`${srv.url}/api/workpapers/delete`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ clientUuid: activeCid, relativePath: '2026/tb.csv', actor: 'staff' }),
      });
      assert.equal(wpDel.status, 200);

      const wpDenied = await fetch(`${srv.url}/api/workpapers/restore`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ clientUuid: activeCid, relativePath: '2026/tb.csv', actor: 'staff', actorRole: 'staff' }),
      });
      assert.equal(wpDenied.status, 403);

      const wpOk = await fetch(`${srv.url}/api/workpapers/restore`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ clientUuid: activeCid, relativePath: '2026/tb.csv', actor: 'owner', actorRole: 'owner' }),
      });
      assert.equal(wpOk.status, 200);

      const wpList = await fetch(`${srv.url}/api/workpapers`);
      assert.equal(wpList.status, 200);
      const wpNote = await fetch(`${srv.url}/api/workpapers/write`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ relativePath: '2026/noted.csv', content: 'x', note: 'reviewed' }),
      });
      assert.equal(wpNote.status, 200);
      const wpVer = await fetch(`${srv.url}/api/workpapers/restore`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ relativePath: '2026/noted.csv', actorRole: 'owner', version: 1 }),
      });
      assert.equal(wpVer.status, 200);
      await fetch(`${srv.url}/api/workpapers/delete`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ clientUuid: activeCid, relativePath: '2026/noted.csv', actor: 'staff' }),
      });

      // 4. Client Graph API
      const c1 = (await (await fetch(`${srv.url}/api/clients/register`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ clientNumber: '1234', displayName: 'Smith Parents', entityKind: 'individual', aliasSystem: 'prosystem', aliasExternalId: 'PS-1234' }),
      })).json()) as { client: { uuid: string } };
      const c2 = (await (await fetch(`${srv.url}/api/clients/register`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ clientNumber: '1234a', displayName: 'Alex Smith', entityKind: 'individual' }),
      })).json()) as { client: { uuid: string } };

      const linkRes = await fetch(`${srv.url}/api/clients/link`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ fromClientUuid: c2.client.uuid, toClientUuid: c1.client.uuid, kind: 'dependent_of', effectiveFromYear: 2020 }),
      });
      assert.equal(linkRes.status, 200);
      const linkBody = (await linkRes.json()) as { link: { id: string } };

      const endRes = await fetch(`${srv.url}/api/clients/link/end-date`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ linkId: linkBody.link.id, effectiveToYear: 2025 }),
      });
      assert.equal(endRes.status, 200);

      const matchRes = await fetch(`${srv.url}/api/clients/match-folders`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ folderNames: ['1234 - Smith', 'Unknown'] }),
      });
      assert.equal(matchRes.status, 200);

      const graphRes = await fetch(`${srv.url}/api/clients/graph`);
      assert.equal(graphRes.status, 200);

      // Error branches for API coverage (bad JSON, duplicate client, invalid snapshot restore, bad link)
      const badJson = await fetch(`${srv.url}/api/backup/snapshots`, { method: 'POST', headers, body: '{bad' });
      assert.equal(badJson.status, 400);
      const badRestore = await fetch(`${srv.url}/api/backup/snapshots/restore`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ snapshotId: 'missing', targetDir: restoreDir }),
      });
      assert.equal(badRestore.status, 400);
      const badWp = await fetch(`${srv.url}/api/workpapers/write`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ clientUuid: activeCid, relativePath: '../escape', content: 'x', actor: 'a' }),
      });
      assert.equal(badWp.status, 403);
      const badDel = await fetch(`${srv.url}/api/workpapers/delete`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ clientUuid: activeCid, relativePath: 'nope.csv', actor: 'staff' }),
      });
      assert.equal(badDel.status, 400);
      const dupClient = await fetch(`${srv.url}/api/clients/register`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ clientNumber: '1234', displayName: 'Dup', entityKind: 'individual' }),
      });
      assert.equal(dupClient.status, 400);
      const badLink = await fetch(`${srv.url}/api/clients/link`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ fromClientUuid: c1.client.uuid, toClientUuid: c1.client.uuid, kind: 'dependent_of', effectiveFromYear: 2020 }),
      });
      assert.equal(badLink.status, 400);
      const badEnd = await fetch(`${srv.url}/api/clients/link/end-date`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ linkId: 'missing', effectiveToYear: 2025 }),
      });
      assert.equal(badEnd.status, 400);
      const badMatch = await fetch(`${srv.url}/api/clients/match-folders`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ folderNamesText: '1234 - Smith\nRandom', customPattern: ['(', 'a+', ')+'].join('') }),
      });
      assert.equal(badMatch.status, 400);
      for (const path of ['/api/backup/snapshots/restore', '/api/workpapers/write', '/api/workpapers/delete', '/api/workpapers/restore', '/api/clients/register', '/api/clients/link', '/api/clients/link/end-date', '/api/clients/match-folders']) {
        const r = await fetch(`${srv.url}${path}`, { method: 'POST', headers, body: '{bad' });
        assert.equal(r.status, 400);
      }

      // Re-render /firm after populating snapshots, workpapers, and clients so populated table rows render cleanly
      const firmAfter = await fetch(`${srv.url}/firm`);
      assert.equal(firmAfter.status, 200);
      const htmlAfter = await firmAfter.text();
      assert.ok(htmlAfter.includes('Smith Parents'));
      assert.ok(htmlAfter.includes('2026/tb.csv'));
    } finally {
      await srv.close();
    }
  });
});
