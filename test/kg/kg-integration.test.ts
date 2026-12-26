import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { main as runCli } from '../../src/cli/main.ts';
import { Books } from '../../src/core/index.ts';
import {
  FirmKnowledgeStore,
  KgAuthoredStore,
  KgIndexStore,
  ClientKnowledgeGraph,
} from '../../src/kg/index.ts';
import { handleMcpRequest } from '../../src/mcp/index.ts';
import { createAirgapBoundary } from '../../src/security/index.ts';
import { createWorkspaceSession, startSaUiServer } from '../../src/ui/index.ts';

function makeTempDir(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

function makeCliIo(): {
  readonly io: {
    out(t: string): void;
    err(t: string): void;
    readonly interactive: boolean;
    prompt(q: string): Promise<string>;
  };
  readonly stdout: string[];
  readonly stderr: string[];
} {
  const stdout: string[] = [];
  const stderr: string[] = [];
  return {
    stdout,
    stderr,
    io: {
      out: (t) => stdout.push(t),
      err: (t) => stderr.push(t),
      interactive: false,
      prompt: () => Promise.resolve(''),
    },
  };
}

function seedSampleBooks(booksPath: string, dir: string): void {
  mkdirSync(dirname(booksPath), { recursive: true });
  const books = Books.create(booksPath, { name: 'Alpha Widget LLC' });
  try {
    books.addActor({ handle: 'owner', kind: 'human', displayName: 'Owner' }, 'system');
    books.addAccount({ number: '1000', name: 'Operating Cash', class: 'A' }, 'owner');
    books.addAccount({ number: '6100', name: 'Software Expense', class: 'X' }, 'owner');
    const srcFile = join(dir, 'invoice-cloud.txt');
    writeFileSync(srcFile, 'Cloud hosting invoice for Q4 2026: $250.00', 'utf8');
    const src = books.addSource({ path: srcFile, provenance: 'client', mediaType: 'text/plain' }, 'owner');
    const prop = books.propose(
      {
        date: '2026-10-15',
        memo: 'Q4 cloud hosting renewal',
        cites: [{ source: src.displayNo, quote: 'Cloud hosting invoice' }],
        lines: [
          { account: '6100', amountCents: 25_000n },
          { account: '1000', amountCents: -25_000n },
        ],
      },
      'owner',
    );
    const subj = books.subject(`proposal:${prop.id}`);
    books.sign({ subject: subj.ref, role: 'approver', statement: 'Approved', contentHash: subj.contentHash }, 'owner');
    books.post(prop.id, 'owner');
  } finally {
    books.close();
  }
}

describe('Per-Client Knowledge Graph (ADR 0016) Integration', () => {
  it('chains nodes and edges, searches via FTS5, traverses 2 hops, and rebuilds with bit-for-bit parity', () => {
    const dir = makeTempDir('sa-kg-int-');
    try {
      const authoredPath = join(dir, 'kg-authored.sqlite');
      const indexPath = join(dir, 'kg-index.sqlite');
      const authored = KgAuthoredStore.open(authoredPath, 'alpha-llc');
      const doc = authored.appendNode({
        id: 'doc:lease-2026',
        clientId: 'alpha-llc',
        actor: 'owner',
        nodeType: 'document',
        title: 'Warehouse Lease Agreement 2026',
        body: 'Five-year commercial warehouse lease with escalation clause and ASC 842 classification.',
        ref: 'src:S-0001',
        metadata: JSON.parse('{"category":"lease","__proto__":"ignored"}') as Record<string, string>,
      });
      const wp = authored.appendNode({
        id: 'wp:asc842-memo',
        clientId: 'alpha-llc',
        actor: 'owner',
        nodeType: 'workpaper',
        title: 'ASC 842 Lease Classification Memo',
        body: 'Operating lease right-of-use asset measurement and discount rate analysis.',
      });
      const pol = authored.appendNode({
        id: 'pol:lease-threshold',
        clientId: 'alpha-llc',
        actor: 'owner',
        nodeType: 'policy',
        title: 'Short-Term Lease Capitalization Policy',
        body: 'Leases under 12 months are expensed straight-line without ROU asset recognition.',
      });
      authored.appendEdge({
        clientId: 'alpha-llc',
        actor: 'owner',
        edgeType: 'supports',
        fromId: doc.id,
        toId: wp.id,
        rationale: 'Lease agreement supports ASC 842 memo',
      });
      authored.appendEdge({
        clientId: 'alpha-llc',
        actor: 'owner',
        edgeType: 'cites',
        fromId: wp.id,
        toId: pol.id,
        rationale: 'Memo cites short-term lease capitalization policy',
      });

      const verify = authored.verifyChain();
      assert.equal(verify.ok, true);
      assert.equal(verify.count, 5);
      assert.equal(verify.headSeq, 5);

      const index = KgIndexStore.open(indexPath, 'alpha-llc');
      assert.equal(index.isStale(authored), true);
      const firstRebuild = index.rebuildFromAuthored(authored);
      assert.equal(firstRebuild.nodeCount, 3);
      assert.equal(firstRebuild.edgeCount, 2);
      assert.equal(index.isStale(authored), false);

      // Exact ref boost + FTS5 search + nodeType filter
      const exactHits = index.search('src:S-0001', { clientId: 'alpha-llc' });
      assert.equal(exactHits[0]?.nodeId, 'doc:lease-2026');
      assert.equal(exactHits[0]?.sanitized, true);

      const ftsHits = index.search('escalation warehouse', { nodeTypes: ['document'] });
      assert.equal(ftsHits.length, 1);
      assert.equal(ftsHits[0]?.nodeId, 'doc:lease-2026');

      // OR fallback when AND has 0 hits
      const orHits = index.search('escalation nonexistenttermxyz');
      assert.equal(orHits.length, 1);

      // 2-hop traversal: doc -> wp (hop 1) -> pol (hop 2)
      const nb2 = index.getNeighbors('doc:lease-2026', { maxHops: 2 });
      assert.equal(nb2.neighbors.length, 2);
      assert.equal(nb2.neighbors[0]?.hop, 1);
      assert.equal(nb2.neighbors[0]?.nodeId, 'wp:asc842-memo');
      assert.equal(nb2.neighbors[1]?.hop, 2);
      assert.equal(nb2.neighbors[1]?.nodeId, 'pol:lease-threshold');

      // Filtered edgeType traversal
      const nb1Filtered = index.getNeighbors('doc:lease-2026', { maxHops: 2, edgeTypes: ['supports'] });
      assert.equal(nb1Filtered.neighbors.length, 1);

      // Wipe index file completely and rebuild from kg-authored alone -> bit-for-bit parity
      index.close();
      unlinkSync(indexPath);
      const rebuiltIndex = KgIndexStore.open(indexPath, 'alpha-llc');
      const secondRebuild = rebuiltIndex.rebuildFromAuthored(authored);
      assert.equal(secondRebuild.contentDigest, firstRebuild.contentDigest);
      assert.deepEqual(
        rebuiltIndex.getNeighbors('doc:lease-2026', { maxHops: 2 }),
        nb2,
      );
      rebuiltIndex.close();
      authored.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('supports human-reviewed firm-layer promotion (approve + reject) with chain integrity', () => {
    const dir = makeTempDir('sa-kg-firm-');
    try {
      const authored = KgAuthoredStore.open(join(dir, 'client.kg-authored.sqlite'), 'alpha-llc');
      const pol = authored.appendNode({
        id: 'pol:de-minimis',
        clientId: 'alpha-llc',
        actor: 'owner',
        nodeType: 'policy',
        title: 'De Minimis Safe Harbor Capitalization Policy',
        body: 'Expense tangible property items under $2,500 per invoice under Reg. 1.263(a)-1(f).',
      });
      const finding = authored.appendNode({
        id: 'find:cutoff',
        clientId: 'alpha-llc',
        actor: 'owner',
        nodeType: 'finding',
        title: 'Year-End Cutoff Checklist Template',
        body: 'Inspect subsequent cash disbursements for unrecorded liabilities.',
      });

      const firm = FirmKnowledgeStore.open(join(dir, 'kg-firm.sqlite'));
      const prop1 = firm.proposeFirmPromotion({
        sourceStore: authored,
        clientNodeId: pol.id,
        rationale: 'Reusable tax capitalization safe harbor guidance across engagements',
        proposedBy: 'staff-cpa',
      });
      assert.equal(prop1.status, 'pending');
      assert.equal(firm.listProposals('pending').length, 1);

      const approved = firm.approveFirmPromotion(prop1.proposalId, 'managing-partner', 'Reviewed and clean');
      assert.equal(approved.proposal.status, 'approved');
      assert.equal(approved.firmNode.clientId, 'firm');
      assert.equal(firm.listFirmNodes().length, 1);
      assert.equal(firm.verifyFirmChain().ok, true);

      const prop2 = firm.proposeFirmPromotion({
        sourceStore: authored,
        clientNodeId: finding.id,
        rationale: 'Potential firm cutoff checklist item',
        proposedBy: 'staff-cpa',
      });
      const rejected = firm.rejectFirmPromotion(prop2.proposalId, 'managing-partner', 'Duplicate of existing firm template');
      assert.equal(rejected.status, 'rejected');
      assert.equal(firm.listProposals().length, 2);

      // Cannot re-approve an already decided proposal or use non-human reviewer
      assert.throws(() => firm.approveFirmPromotion(prop1.proposalId, 'managing-partner'), /already approved/);
      assert.throws(() => firm.approveFirmPromotion(prop2.proposalId, 'agent'), /human reviewer/);

      firm.close();
      authored.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('exposes read-only search_workpapers & get_neighbors via airgapped MCP server', () => {
    const dir = makeTempDir('sa-kg-mcp-');
    const clientDir = join(dir, 'acme-2026');
    try {
      const booksPath = join(clientDir, 'books.sqlite');
      seedSampleBooks(booksPath, dir);
      const books = Books.open(booksPath);
      const boundary = createAirgapBoundary({
        intakeDir: (writeFileSync(join(dir, '.keep'), ''), dir),
        stagingDir: makeTempDir('sa-kg-stage-'),
        network: { allowRemoteByok: false },
      });
      try {
        // Before KG is built, search_workpapers is strictly read-only and returns indexed: false
        const unindexed = handleMcpRequest(
          books,
          boundary,
          { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'search_workpapers', arguments: { query: 'cloud' } } },
          'Rules',
        );
        assert.equal((unindexed.result as { indexed: boolean }).indexed, false);

        // Now sync and build client KG
        const kg = ClientKnowledgeGraph.open(booksPath);
        const addedFirst = kg.syncFromBooks(books);
        const addedSecond = kg.syncFromBooks(books);
        assert.ok(addedFirst >= 4);
        assert.equal(addedSecond, 0);
        kg.close();

        // tools/list includes both new tools
        const listRes = handleMcpRequest(books, boundary, { jsonrpc: '2.0', id: 2, method: 'tools/list' }, 'Rules');
        const toolNames = ((listRes.result as { tools: { name: string }[] }).tools).map((t) => t.name);
        assert.ok(toolNames.includes('search_workpapers'));
        assert.ok(toolNames.includes('get_neighbors'));

        // search_workpapers returns grounded hits with SHA-256 citations
        const searchRes = handleMcpRequest(
          books,
          boundary,
          {
            jsonrpc: '2.0',
            id: 3,
            method: 'tools/call',
            params: { name: 'search_workpapers', arguments: { query: 'cloud hosting', clientId: 'acme-2026', limit: 5 } },
          },
          'Rules',
        );
        const sr = searchRes.result as { indexed: boolean; hits: { nodeId: string; sourceSha256: string }[] };
        assert.equal(sr.indexed, true);
        assert.ok(sr.hits.length >= 1);
        assert.match(sr.hits[0]?.sourceSha256 ?? '', /^[0-9a-f]{64}$/);

        // get_neighbors traverses je:1 -> src:S-0001 via cites edge
        const nbRes = handleMcpRequest(
          books,
          boundary,
          {
            jsonrpc: '2.0',
            id: 4,
            method: 'tools/call',
            params: { name: 'get_neighbors', arguments: { nodeId: 'je:1', maxHops: 2, edgeTypes: ['cites'] } },
          },
          'Rules',
        );
        const nr = nbRes.result as { neighbors: { nodeId: string; viaEdgeType: string }[] };
        assert.equal(nr.neighbors.length, 1);
        assert.equal(nr.neighbors[0]?.nodeId, 'src:S-0001');
        assert.equal(nr.neighbors[0]?.viaEdgeType, 'cites');
      } finally {
        books.close();
        rmSync(boundary.stagingRoot, { recursive: true, force: true });
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('runs CLI subcommands (kg-rebuild, kg-verify, kg-search, kg-neighbors, kg-promote) end-to-end', async () => {
    const dir = makeTempDir('sa-kg-cli-');
    try {
      const booksPath = join(dir, 'client-cli', 'books.sqlite');
      seedSampleBooks(booksPath, dir);

      const r1 = makeCliIo();
      assert.equal(await runCli(['kg-rebuild', '--books', booksPath, '--json'], r1.io), 0);
      assert.ok(JSON.parse(r1.stdout.join('')).nodeCount >= 4);

      const r2 = makeCliIo();
      assert.equal(await runCli(['kg-verify', '--books', booksPath], r2.io), 0);
      assert.match(r2.stdout.join(''), /OK: kg-authored chain verified/);

      const r3 = makeCliIo();
      assert.equal(await runCli(['kg-search', 'cloud', '--books', booksPath, '--limit', '5', '--node-type', 'transaction'], r3.io), 0);
      assert.match(r3.stdout.join(''), /je:1/);

      const r4 = makeCliIo();
      assert.equal(await runCli(['kg-neighbors', 'je:1', '--books', booksPath, '--hops', '2', '--edge-type', 'cites'], r4.io), 0);
      assert.match(r4.stdout.join(''), /src:S-0001/);

      // Add a clean policy node and promote + approve via CLI
      const kg = ClientKnowledgeGraph.open(booksPath);
      kg.recordNode({
        id: 'pol:software-exp',
        actor: 'owner',
        nodeType: 'policy',
        title: 'SaaS Subscription Expense Policy',
        body: 'Monthly cloud subscriptions without ownership transfer are expensed as incurred.',
      });
      kg.close();

      const r5 = makeCliIo();
      assert.equal(
        await runCli(
          ['kg-promote', 'pol:software-exp', '--books', booksPath, '--rationale', 'Standard SaaS policy', '--as', 'owner', '--json'],
          r5.io,
        ),
        0,
      );
      const propId = (JSON.parse(r5.stdout.join('')) as { proposalId: string }).proposalId;

      const r6 = makeCliIo();
      assert.equal(
        await runCli(['kg-promote', '--books', booksPath, '--approve', propId, '--reviewer', 'partner-cpa'], r6.io),
        0,
      );
      assert.match(r6.stdout.join(''), /Approved/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('persists universal intake binder docs durably across sa ui restarts and serves /api/kg/* routes', async () => {
    const dir = makeTempDir('sa-kg-ui-');
    try {
      const booksPath = join(dir, 'clients', 'beta-co', 'books.sqlite');
      seedSampleBooks(booksPath, dir);
      const srv = await startSaUiServer({ dir, booksPath, port: 0 });
      try {
        const csrfMatch = (await (await fetch(`${srv.url}/firm`)).text()).match(/meta name="sov-csrf" content="([^"]+)"/);
        const csrf = csrfMatch?.[1] ?? '';
        assert.ok(csrf.length > 0);

        // Firm page renders KG card with strict CSP (no inline style= or onclick=)
        const firmHtml = await (await fetch(`${srv.url}/firm`)).text();
        assert.ok(firmHtml.includes('data-testid="kg-chain-badge"'));
        assert.ok(firmHtml.includes('data-testid="kg-search-input"'));
        assert.ok(firmHtml.includes('data-testid="kg-neighbors-input"'));
        assert.ok(firmHtml.includes('data-testid="kg-promote-queue"'));
        assert.equal(firmHtml.includes('onclick='), false);

        // Universal ingest persists binderDoc into kg-authored
        const csvContent = 'Date,Description,Amount\n2026-10-20,Office Supplies,-45.00\n';
        const ingestRes = await fetch(`${srv.url}/api/ingest/universal`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Sovereign-CSRF': csrf },
          body: JSON.stringify({
            filename: 'october-bank.csv',
            contentBase64: Buffer.from(csvContent, 'utf8').toString('base64'),
            bankAcct: '1000',
          }),
        });
        assert.equal(ingestRes.status, 201);

        // Fresh session simulates server restart -> binderDocs are durably restored from kg-authored!
        const restartedSession = createWorkspaceSession(dir, booksPath);
        assert.ok(restartedSession.binderDocs.some((d) => d.sourceFile === 'october-bank.csv'));

        // Live /api/kg/* routes
        const searchRes = await (await fetch(`${srv.url}/api/kg/search?q=cloud`)).json() as { hits: unknown[] };
        assert.ok(searchRes.hits.length >= 1);

        const nbRes = await (await fetch(`${srv.url}/api/kg/neighbors?nodeId=je:1&maxHops=2`)).json() as { neighbors: unknown[] };
        assert.equal(nbRes.neighbors.length, 1);

        const verifyRes = await (await fetch(`${srv.url}/api/kg/verify`)).json() as { client: { ok: boolean } };
        assert.equal(verifyRes.client.ok, true);

        // Add clean policy node and run /api/kg/promote + /api/kg/promote/decide
        const kg = ClientKnowledgeGraph.open(booksPath);
        kg.recordNode({
          id: 'pol:ui-test',
          actor: 'owner',
          nodeType: 'policy',
          title: 'Prepaid Insurance Amortization',
          body: 'Amortize annual commercial insurance policies ratably over 12 months.',
        });
        kg.close();

        const promRes = await fetch(`${srv.url}/api/kg/promote`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Sovereign-CSRF': csrf },
          body: JSON.stringify({ clientNodeId: 'pol:ui-test', rationale: 'Firm-wide prepaid amortization rule' }),
        });
        assert.equal(promRes.status, 201);
        const promData = (await promRes.json()) as { proposal: { proposalId: string } };

        const decideRes = await fetch(`${srv.url}/api/kg/promote/decide`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Sovereign-CSRF': csrf },
          body: JSON.stringify({
            proposalId: promData.proposal.proposalId,
            decision: 'approve',
            reviewer: 'partner-cpa',
            notes: 'Approved in UI test',
          }),
        });
        assert.equal(decideRes.status, 200);
      } finally {
        await srv.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
  it('covers API, MCP, CLI, and store error/edge branches for >=90% branch coverage', async () => {
    const dir = makeTempDir('sa-kg-branch-');
    try {
      // 1. Store validation edge cases (invalid nodeType/edgeType, dangling edge, empty fields, bad sha256)
      const authored = KgAuthoredStore.open(join(dir, 'a.sqlite'), 'branch-co');
      assert.throws(() => authored.appendNode({ clientId: 'other', actor: 'o', nodeType: 'policy', title: 'T', body: 'B' }), /cross-client/);
      assert.throws(() => authored.appendNode({ clientId: 'branch-co', actor: 'o', nodeType: 'bad' as 'policy', title: 'T', body: 'B' }), /invalid nodeType/);
      assert.throws(() => authored.appendNode({ clientId: 'branch-co', actor: '', nodeType: 'policy', title: 'T', body: 'B' }), /non-empty/);
      assert.throws(() => authored.appendNode({ clientId: 'branch-co', actor: 'o', nodeType: 'policy', title: 'T', body: 'B', sourceSha256: 'not-hex' }), /64-char/);
      const n1 = authored.appendNode({ clientId: 'branch-co', actor: 'o', nodeType: 'policy', title: 'Policy One', body: 'A'.repeat(220) });
      assert.throws(() => authored.appendEdge({ clientId: 'branch-co', actor: 'o', edgeType: 'bad' as 'cites', fromId: n1.id, toId: n1.id, rationale: 'r' }), /invalid edgeType/);
      assert.throws(() => authored.appendEdge({ clientId: 'branch-co', actor: 'o', edgeType: 'cites', fromId: 'missing', toId: n1.id, rationale: 'r' }), /fromId/);
      assert.throws(() => authored.appendEdge({ clientId: 'branch-co', actor: 'o', edgeType: 'cites', fromId: n1.id, toId: 'missing', rationale: 'r' }), /toId/);

      const idx = KgIndexStore.open(join(dir, 'i.sqlite'), 'branch-co');
      assert.equal(idx.meta(), null);
      idx.rebuildFromAuthored(authored);
      assert.equal(idx.search('   ').length, 0);
      assert.throws(() => idx.search('Policy', { nodeTypes: ['bad' as 'policy'] }), /invalid nodeType/);
      assert.throws(() => idx.getNeighbors('', { maxHops: 1 }), /non-empty/);
      assert.throws(() => idx.getNeighbors('missing-node', { maxHops: 1 }), /not found/);
      assert.throws(() => idx.getNeighbors(n1.id, { edgeTypes: ['bad' as 'cites'] }), /invalid edgeType/);
      const longHit = idx.search('Policy One');
      assert.ok((longHit[0]?.snippet ?? '').endsWith('...'));
      idx.close();

      // Firm store error branches (missing node, missing proposal, empty notes)
      const firm = FirmKnowledgeStore.open(join(dir, 'firm.sqlite'));
      assert.throws(() => firm.proposeFirmPromotion({ sourceStore: authored, clientNodeId: 'nope', rationale: 'r', proposedBy: 'u' }), /not found/);
      assert.throws(() => firm.proposeFirmPromotion({ sourceStore: authored, clientNodeId: n1.id, rationale: '', proposedBy: 'u' }), /non-empty/);
      assert.throws(() => firm.proposeFirmPromotion({ sourceStore: authored, clientNodeId: n1.id, rationale: 'r', proposedBy: '' }), /non-empty/);
      assert.throws(() => firm.getProposal('prom:missing'), /not found/);
      const prop = firm.proposeFirmPromotion({ sourceStore: authored, clientNodeId: n1.id, rationale: 'Good rule', proposedBy: 'staff' });
      assert.throws(() => firm.rejectFirmPromotion(prop.proposalId, 'partner', '   '), /notes/);
      firm.close();
      authored.close();

      // 2. CLI error & reject branches
      const booksPath = join(dir, 'cli-err', 'books.sqlite');
      seedSampleBooks(booksPath, dir);
      const kg = ClientKnowledgeGraph.open(booksPath);
      const nPol = kg.recordNode({ id: 'pol:cli-rej', actor: 'owner', nodeType: 'policy', title: 'Travel Policy', body: 'Standard per diem rules.' });
      kg.recordEdge({ actor: 'owner', edgeType: 'supports', fromId: nPol.id, toId: nPol.id, rationale: 'self' });
      kg.close();

      const cBad1 = makeCliIo();
      assert.notEqual(await runCli(['kg-search', '--books', booksPath], cBad1.io), 0);
      const cBad2 = makeCliIo();
      assert.notEqual(await runCli(['kg-search', 'travel', '--books', booksPath, '--limit', '0'], cBad2.io), 0);
      const cBad3 = makeCliIo();
      assert.notEqual(await runCli(['kg-search', 'travel', '--books', booksPath, '--node-type', 'bogus'], cBad3.io), 0);
      const cBad4 = makeCliIo();
      assert.notEqual(await runCli(['kg-neighbors', 'pol:cli-rej', '--books', booksPath, '--edge-type', 'bogus'], cBad4.io), 0);
      const cNoHits = makeCliIo();
      assert.equal(await runCli(['kg-search', 'zzznomatch999', '--books', booksPath], cNoHits.io), 0);
      const cNoNb = makeCliIo();
      assert.equal(await runCli(['kg-neighbors', 'pol:cli-rej', '--books', booksPath], cNoNb.io), 0);

      // CLI propose + reject
      const cProp = makeCliIo();
      assert.equal(await runCli(['kg-promote', 'pol:cli-rej', '--books', booksPath, '--rationale', 'Travel rule', '--json'], cProp.io), 0);
      const rejId = (JSON.parse(cProp.stdout.join('')) as { proposalId: string }).proposalId;
      const cRej = makeCliIo();
      assert.equal(await runCli(['kg-promote', '--books', booksPath, '--reject', rejId, '--reviewer', 'partner', '--notes', 'Not needed'], cRej.io), 0);

      // 3. MCP validation error branches (missing query/nodeId, bad nodeTypes, bad limit, unindexed get_neighbors)
      const unindexedPath = join(dir, 'unindexed-co', 'books.sqlite');
      seedSampleBooks(unindexedPath, dir);
      const unBooks = Books.open(unindexedPath);
      const stg = makeTempDir('sa-kg-br-stg-');
      const boundary = createAirgapBoundary({ intakeDir: dir, stagingDir: stg, network: { allowRemoteByok: false } });
      try {
        const e1 = handleMcpRequest(unBooks, boundary, { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'search_workpapers', arguments: {} } }, 'R');
        assert.ok(e1.error !== undefined);
        const e2 = handleMcpRequest(unBooks, boundary, { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'search_workpapers', arguments: { query: 'x', limit: 1.5 } } }, 'R');
        assert.ok(e2.error !== undefined);
        const e3 = handleMcpRequest(unBooks, boundary, { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'search_workpapers', arguments: { query: 'x', nodeTypes: 'not-array' } } }, 'R');
        assert.ok(e3.error !== undefined);
        const e4 = handleMcpRequest(unBooks, boundary, { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'search_workpapers', arguments: { query: 'x', nodeTypes: ['bad'] } } }, 'R');
        assert.ok(e4.error !== undefined);
        const e5 = handleMcpRequest(unBooks, boundary, { jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'search_workpapers', arguments: { query: 'x', clientId: '' } } }, 'R');
        assert.ok(e5.error !== undefined);
        const e6 = handleMcpRequest(unBooks, boundary, { jsonrpc: '2.0', id: 6, method: 'tools/call', params: { name: 'get_neighbors', arguments: {} } }, 'R');
        assert.ok(e6.error !== undefined);
        const e7 = handleMcpRequest(unBooks, boundary, { jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'get_neighbors', arguments: { nodeId: 'je:1' } } }, 'R');
        assert.ok(e7.error !== undefined);
      } finally {
        unBooks.close();
        rmSync(stg, { recursive: true, force: true });
      }

      // 4. UI API error paths & pending proposal rendering in kg-card.ts
      const emptyDir = makeTempDir('sa-kg-ui-empty-');
      const emptySrv = await startSaUiServer({ dir: emptyDir, port: 0 });
      try {
        const emptyCsrf = emptySrv.csrfToken;
        assert.equal((await fetch(`${emptySrv.url}/api/kg/search?q=test`)).status, 200);
        assert.equal((await fetch(`${emptySrv.url}/api/kg/neighbors?nodeId=je:1`)).status, 400);
        assert.equal((await fetch(`${emptySrv.url}/api/kg/verify`)).status, 400);
        assert.equal(
          (await fetch(`${emptySrv.url}/api/kg/promote`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'X-Sovereign-CSRF': emptyCsrf },
            body: JSON.stringify({ clientNodeId: 'x', rationale: 'y' }),
          })).status,
          400,
        );
        assert.equal(
          (await fetch(`${emptySrv.url}/api/kg/promote/decide`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'X-Sovereign-CSRF': emptyCsrf },
            body: JSON.stringify({ proposalId: 'x', decision: 'invalid', reviewer: 'owner' }),
          })).status,
          400,
        );
      } finally {
        await emptySrv.close();
        rmSync(emptyDir, { recursive: true, force: true });
      }

      // Pending promotion rendered on /firm + reject via /api/kg/promote/decide + error paths
      const srv = await startSaUiServer({ dir, booksPath, port: 0 });
      try {
        const csrf = srv.csrfToken;
        const pRes = await fetch(`${srv.url}/api/kg/promote`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Sovereign-CSRF': csrf },
          body: JSON.stringify({ clientNodeId: 'pol:cli-rej', rationale: 'UI pending queue test' }),
        });
        assert.equal(pRes.status, 201);
        const pId = ((await pRes.json()) as { proposal: { proposalId: string } }).proposal.proposalId;

        const firmHtml = await (await fetch(`${srv.url}/firm`)).text();
        assert.ok(firmHtml.includes('data-testid="btn-kg-approve"'));
        assert.ok(firmHtml.includes('data-testid="btn-kg-reject"'));

        // Reject via API
        const rejRes = await fetch(`${srv.url}/api/kg/promote/decide`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Sovereign-CSRF': csrf },
          body: JSON.stringify({ proposalId: pId, decision: 'reject', reviewer: 'partner', notes: 'UI reject test' }),
        });
        assert.equal(rejRes.status, 200);

        // Missing nodeId on /api/kg/neighbors returns 400
        assert.equal((await fetch(`${srv.url}/api/kg/neighbors?nodeId=missing&limit=5&edgeTypes=cites`)).status, 400);
        // Invalid search limit returns 400
        assert.equal((await fetch(`${srv.url}/api/kg/search?q=travel&limit=9999&nodeTypes=policy`)).status, 400);
      } finally {
        await srv.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
