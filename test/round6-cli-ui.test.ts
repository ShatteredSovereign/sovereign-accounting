import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { main, type Io } from '../src/cli/main.ts';
import { Books } from '../src/core/index.ts';
import { startSaUiServer } from '../src/ui/server.ts';

function captureIo(): { io: Io; out: string[]; err: string[] } {
  const out: string[] = [];
  const err: string[] = [];
  return {
    out,
    err,
    io: {
      out: (s: string) => { out.push(s); },
      err: (s: string) => { err.push(s); },
      interactive: false,
      prompt: () => Promise.resolve(''),
    },
  };
}

describe('Round 6: CLI & Live HTTP API Integration', () => {
  it('runs binder export, acl set/request/decide/alerts, and workspace resolve via CLI', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'sa-r6-cli-'));
    try {
      const booksPath = join(dir, 'books.sqlite');
      const books = Books.create(booksPath, { name: 'CLI Test LLC' });
      books.addActor({ handle: 'owner', kind: 'human', displayName: 'Owner' });
      books.addAccount({ number: '1000', name: 'Cash', class: 'A' }, 'owner');
      books.addAccount({ number: '4000', name: 'Revenue', class: 'R' }, 'owner');
      const sf = join(dir, 's1.txt'); writeFileSync(sf, 'sale', 'utf8');
      const src = books.addSource({ path: sf }, 'owner');
      const p = books.propose(
        { date: '2026-12-01', memo: 'Sale', cites: [{ source: src.displayNo }], lines: [{ account: '1000', amountCents: 10_000n }, { account: '4000', amountCents: -10_000n }] },
        'owner',
      );
      const s = books.subject(`proposal:${p.id}`);
      books.sign({ subject: s.ref, role: 'approver', statement: 'OK', contentHash: s.contentHash }, 'owner');
      books.post(p.id, 'owner');
      books.close();

      // 1. sa binder export
      const bOut = join(dir, 'binder');
      const c1 = captureIo();
      const rc1 = await main(
        ['binder', 'export', '--books', booksPath, '--client', 'acme', '--period', '2026-12', '--preset', 'monthly_close', '--out', bOut, '--json'],
        c1.io,
      );
      assert.equal(rc1, 0);
      assert.ok(existsSync(join(bOut, 'binder.html')));
      assert.ok(existsSync(join(bOut, 'binder-manifest.json')));

      // 2. sa acl set -> request -> decide -> alerts
      const c2 = captureIo();
      assert.equal(
        await main(['acl', 'set', '--data-dir', dir, '--client', 'vip', '--tier', 'partner_only', '--assigned', 'p1'], c2.io),
        0,
      );
      const c3 = captureIo();
      assert.equal(
        await main(['acl', 'request', '--data-dir', dir, '--client', 'vip', '--seat', 'staff1', '--reason', 'Audit tie-out', '--json'], c3.io),
        0,
      );
      const req = JSON.parse(c3.out.join('')) as { requestId: string };
      const c4 = captureIo();
      assert.equal(
        await main(['acl', 'decide', '--data-dir', dir, '--request', req.requestId, '--decision', 'approve', '--scope', '24h'], c4.io),
        0,
      );
      const c5 = captureIo();
      assert.equal(await main(['acl', 'alerts', '--data-dir', dir], c5.io), 0);
      assert.ok(c5.out.join('').includes('VALID'));

      // 3. sa workspace resolve + text binder export + CLI usage errors
      const c6 = captureIo();
      assert.equal(await main(['workspace', 'resolve', '--data-dir', dir, '--seat', 'owner', '--client', 'acme'], c6.io), 0);
      assert.ok(c6.out.join('').includes('mode=follow'));
      const c7 = captureIo();
      assert.equal(
        await main(['binder', 'export', '--books', booksPath, '--period', '2026-12', '--out', join(dir, 'binder2')], c7.io),
        0,
      );
      assert.ok(c7.out.join('').includes('Exported Engagement Binder'));
      assert.equal(await main(['binder', 'export', '--books', booksPath, '--period', '2026-12', '--preset', 'bad', '--out', bOut], captureIo().io), 2);
      assert.equal(await main(['acl', 'set', '--data-dir', dir, '--client', 'vip', '--tier', 'bad'], captureIo().io), 2);
      assert.equal(await main(['acl', 'decide', '--data-dir', dir, '--request', 'r1', '--decision', 'bad'], captureIo().io), 2);
      assert.equal(await main(['acl', 'decide', '--data-dir', dir, '--request', 'r1', '--decision', 'approve', '--scope', 'bad'], captureIo().io), 2);
      assert.equal(await main(['acl', 'alerts', '--data-dir', dir, '--json'], captureIo().io), 0);
      assert.equal(await main(['workspace', 'resolve', '--data-dir', dir, '--json'], captureIo().io), 0);
      assert.equal(await main(['acl', 'set', '--data-dir', dir, '--client', 'vip2', '--tier', 'assigned_only', '--json'], captureIo().io), 0);
      assert.equal(await main(['acl', 'request', '--data-dir', dir, '--client', 'vip2', '--seat', 's2', '--reason', 'Review'], captureIo().io), 0);
      assert.equal(await main(['binder', 'export', '--books', booksPath, '--period', '2026-12', '--as-of', '2026-12-31', '--cash-basis', '--out', join(dir, 'binder3')], captureIo().io), 0);
      assert.equal(await main(['acl', 'set', '--data-dir', dir], captureIo().io), 2);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('serves pop-out views, 3-layer workspace APIs, ACL-filtered palette, binder export, and owner ACL drawer', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'sa-r6-ui-'));
    const booksPath = join(dir, 'books.sqlite');
    const books = Books.create(booksPath, { name: 'UI Test LLC' });
    books.addActor({ handle: 'owner', kind: 'human', displayName: 'Owner' });
    books.addAccount({ number: '1000', name: 'Cash Checking', class: 'A' }, 'owner');
    books.addAccount({ number: '4000', name: 'Consulting Revenue', class: 'R' }, 'owner');
    const sf2 = join(dir, 's2.txt'); writeFileSync(sf2, 'retainer', 'utf8');
    const src2 = books.addSource({ path: sf2 }, 'owner');
    const p = books.propose(
      { date: '2026-12-05', memo: 'Client retainer', cites: [{ source: src2.displayNo }], lines: [{ account: '1000', amountCents: 150_000n }, { account: '4000', amountCents: -150_000n }] },
      'owner',
    );
    const s = books.subject(`proposal:${p.id}`);
    books.sign({ subject: s.ref, role: 'approver', statement: 'OK', contentHash: s.contentHash }, 'owner');
    books.post(p.id, 'owner');
    books.close();

    const srv = await startSaUiServer({ dir, dataDir: dir, booksPath, port: 0 });
    try {
      const headers = { 'content-type': 'application/json', 'x-sovereign-csrf': srv.csrfToken };

      // Pop-out reports route hides left nav & shows Follow/Pin bar
      const popRes = await fetch(`${srv.url}/reports?popout=1&mode=follow&view=gl&account=1000`);
      assert.equal(popRes.status, 200);
      const popHtml = await popRes.text();
      assert.ok(popHtml.includes('data-testid="popout-bar"'));
      assert.ok(popHtml.includes('data-testid="popout-mode-toggle"'));
      assert.ok(popHtml.includes('data-testid="btn-acl-drawer"'));

      // 3-layer workspace APIs
      const cfgRes = await fetch(`${srv.url}/api/workspace/config`);
      assert.equal(cfgRes.status, 200);
      const profRes = await fetch(`${srv.url}/api/workspace/profile`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ defaultMode: 'pin', favoriteViews: ['gl', 'pnl'] }),
      });
      assert.equal(profRes.status, 200);
      const ovRes = await fetch(`${srv.url}/api/workspace/client-override`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ clientId: 'default', basis: 'cash', binderPreset: 'tax_workpaper_pack' }),
      });
      assert.equal(ovRes.status, 200);
      const crepRes = await fetch(`${srv.url}/api/workspace/custom-report`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ name: 'Q4 Cash P&L', view: 'pnl', basis: 'cash', scope: 'client' }),
      });
      assert.equal(crepRes.status, 201);
      const grpRes = await fetch(`${srv.url}/api/workspace/memorized-group`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ name: 'Close Pack', scope: 'firm', reportIds: ['r1'] }),
      });
      assert.equal(grpRes.status, 201);
      const layRes = await fetch(`${srv.url}/api/workspace/layout`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ name: 'Triple Monitor' }),
      });
      assert.equal(layRes.status, 201);

      // Palette search
      const palRes = await fetch(`${srv.url}/api/palette/search?q=Cash`);
      assert.equal(palRes.status, 200);
      const palData = (await palRes.json()) as { items: { title: string }[] };
      assert.ok(palData.items.some((i) => i.title.includes('1000')));

      // Binder export via API
      const bindRes = await fetch(`${srv.url}/api/binder/export`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ preset: 'monthly_close', periodLabel: '2026-12' }),
      });
      assert.equal(bindRes.status, 201);
      const bindData = (await bindRes.json()) as { result: { manifest: { files: unknown[] } } };
      assert.equal(bindData.result.manifest.files.length, 6);

      // ACL APIs (policy -> request -> decide -> revoke -> state)
      const polRes = await fetch(`${srv.url}/api/acl/policy`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ clientId: 'vip-client', tier: 'partner_only', assignedSeatIds: [] }),
      });
      assert.equal(polRes.status, 200);
      const reqRes = await fetch(`${srv.url}/api/acl/request`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ clientId: 'vip-client', seatId: 'staff-2', reason: 'Tax review' }),
      });
      assert.equal(reqRes.status, 201);
      const reqData = (await reqRes.json()) as { request: { requestId: string } };
      const decRes = await fetch(`${srv.url}/api/acl/decide`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ requestId: reqData.request.requestId, decision: 'approve', scope: 'session' }),
      });
      assert.equal(decRes.status, 200);
      const decData = (await decRes.json()) as { grant: { grantId: string } };
      const revRes = await fetch(`${srv.url}/api/acl/revoke`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ grantId: decData.grant.grantId }),
      });
      assert.equal(revRes.status, 200);

      const aclStateRes = await fetch(`${srv.url}/api/acl/state`);
      assert.equal(aclStateRes.status, 200);
      const aclStateData = (await aclStateRes.json()) as { chain: { valid: boolean } };
      assert.equal(aclStateData.chain.valid, true);

      // Validation 400 branches across workspace, binder, and ACL endpoints
      assert.equal((await fetch(`${srv.url}/api/workspace/profile`, { method: 'POST', headers, body: JSON.stringify({ defaultMode: 'bogus' }) })).status, 400);
      assert.equal((await fetch(`${srv.url}/api/workspace/client-override`, { method: 'POST', headers, body: JSON.stringify({ basis: 'bogus' }) })).status, 400);
      assert.equal((await fetch(`${srv.url}/api/workspace/custom-report`, { method: 'POST', headers, body: JSON.stringify({ name: '' }) })).status, 400);
      assert.equal((await fetch(`${srv.url}/api/workspace/memorized-group`, { method: 'POST', headers, body: JSON.stringify({ name: '' }) })).status, 400);
      assert.equal((await fetch(`${srv.url}/api/workspace/layout`, { method: 'POST', headers, body: JSON.stringify({ name: '' }) })).status, 400);
      assert.equal((await fetch(`${srv.url}/api/binder/export`, { method: 'POST', headers, body: JSON.stringify({ preset: 'bogus' }) })).status, 400);
      assert.equal((await fetch(`${srv.url}/api/acl/policy`, { method: 'POST', headers, body: JSON.stringify({ clientId: '', tier: 'bad' }) })).status, 400);
      assert.equal((await fetch(`${srv.url}/api/acl/request`, { method: 'POST', headers, body: JSON.stringify({ clientId: '', reason: '' }) })).status, 400);
      assert.equal((await fetch(`${srv.url}/api/acl/decide`, { method: 'POST', headers, body: JSON.stringify({ requestId: '', decision: 'bad' }) })).status, 400);
      assert.equal((await fetch(`${srv.url}/api/acl/decide`, { method: 'POST', headers, body: JSON.stringify({ requestId: 'missing', decision: 'deny' }) })).status, 400);
      assert.equal((await fetch(`${srv.url}/api/acl/revoke`, { method: 'POST', headers, body: JSON.stringify({ grantId: '' }) })).status, 400);
      assert.equal((await fetch(`${srv.url}/api/acl/revoke`, { method: 'POST', headers, body: JSON.stringify({ grantId: 'missing' }) })).status, 400);

      // Pending request renders inside Owner ACL drawer HTML
      await fetch(`${srv.url}/api/acl/request`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ clientId: 'vip-client', seatId: 'staff-3', reason: 'Year-end check' }),
      });
      const repHtml = await (await fetch(`${srv.url}/reports`)).text();
      assert.ok(repHtml.includes('Year-end check'));

      // Fail-closed 403 when non-partner seat attempts binder export or ACL policy change on partner_only client
      srv.session.contextBus.update({ activeSeatId: 'staff-2', activeSeatName: 'Staff 2', activeSeatRole: 'bookkeeper' });
      const deniedBind = await fetch(`${srv.url}/api/binder/export`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ clientId: 'vip-client', preset: 'monthly_close', periodLabel: '2026-12' }),
      });
      assert.equal(deniedBind.status, 403);
      const deniedPol = await fetch(`${srv.url}/api/acl/policy`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ clientId: 'vip-client', tier: 'standard' }),
      });
      assert.equal(deniedPol.status, 403);

      // Firm-scoped custom report, client-scoped memorized group, firm-wide layout, cash binder export, and invalid JSON bodies
      srv.session.contextBus.update({ activeSeatId: 'owner', activeSeatName: 'Owner', activeSeatRole: 'owner' });
      assert.equal((await fetch(`${srv.url}/api/workspace/custom-report`, { method: 'POST', headers, body: JSON.stringify({ name: 'Firm TB', view: 'trial-balance', basis: 'accrual', scope: 'firm', accountFilter: '1000', comparativePriorPeriod: true }) })).status, 201);
      assert.equal((await fetch(`${srv.url}/api/workspace/memorized-group`, { method: 'POST', headers, body: JSON.stringify({ name: 'Client Pack', scope: 'client', clientId: 'default', reportIds: ['r1'] }) })).status, 201);
      assert.equal((await fetch(`${srv.url}/api/workspace/layout`, { method: 'POST', headers, body: JSON.stringify({ name: 'Firm Wide', firmWide: true }) })).status, 201);
      assert.equal((await fetch(`${srv.url}/api/binder/export`, { method: 'POST', headers, body: JSON.stringify({ preset: 'year_end_review', periodLabel: '2026-12', basis: 'cash' }) })).status, 201);
      assert.equal((await fetch(`${srv.url}/api/workspace/config?seatId=owner&clientId=default`)).status, 200);
      for (const ep of ['/api/workspace/profile', '/api/workspace/client-override', '/api/workspace/custom-report', '/api/workspace/memorized-group', '/api/workspace/layout', '/api/binder/export', '/api/acl/policy', '/api/acl/request', '/api/acl/decide', '/api/acl/revoke']) {
        assert.equal((await fetch(`${srv.url}${ep}`, { method: 'POST', headers, body: '{bad' })).status, 400);
      }

      // Uninitialized books branch on /api/binder/export and /api/palette/search
      const prevPath = srv.session.activeBooksPath;
      srv.session.activeBooksPath = null;
      assert.equal((await fetch(`${srv.url}/api/binder/export`, { method: 'POST', headers, body: JSON.stringify({ preset: 'monthly_close' }) })).status, 400);
      assert.equal((await fetch(`${srv.url}/api/palette/search?q=Home`)).status, 200);
      srv.session.activeBooksPath = prevPath;
    } finally {
      await srv.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
