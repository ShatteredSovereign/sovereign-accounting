import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { deflateSync } from 'node:zlib';
import { main } from '../../src/cli/main.ts';
import { Books } from '../../src/core/books.ts';
import { ingestUniversalFile } from '../../src/intake/universal.ts';
import {
  buildBooksBinderIndex,
  buildTaxExportBridge,
  ClientBinderIndex,
  DEFAULT_LOCAL_PROFILES,
  extractBuiltInPdfText,
  parseCurrencyCents,
  parsePdfBankStatement,
  probeSuiteStatus,
  selectModelRoute,
  sniffFileBuffer,
  tryLoadSiblingModule,
} from '../../src/suite/index.ts';
import { startSaUiServer } from '../../src/ui/server.ts';
import { writeZip } from '../../src/xlsx/zip.ts';

function enc(s: string): Uint8Array {
  return new TextEncoder().encode(s);
}

function makeSimplePdf(lines: readonly string[], compress = false): Uint8Array {
  const ops = lines.map((l) => `(${l.replaceAll('(', '\\(').replaceAll(')', '\\)')}) Tj`).join('\n');
  if (!compress) {
    return enc(`%PDF-1.4\n1 0 obj\n<< /Length ${ops.length} >>\nstream\n${ops}\nendstream\nendobj\n%%EOF`);
  }
  const comp = deflateSync(Buffer.from(ops, 'latin1'));
  const head = Buffer.from(`%PDF-1.4\n1 0 obj\n<< /Filter /FlateDecode /Length ${comp.length} >>\nstream\n`, 'latin1');
  const tail = Buffer.from('\nendstream\nendobj\n%%EOF', 'latin1');
  return new Uint8Array(Buffer.concat([head, comp, tail]));
}

function makeMinimalOle2(streamName: string, bodyText: string, utf16 = false): Uint8Array {
  const header = new Uint8Array(512);
  header.set([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1], 0);
  new DataView(header.buffer).setUint16(30, 9, true); // sector shift 9 -> 512 bytes
  const dir = Buffer.from(streamName, 'utf16le');
  const body = utf16 ? Buffer.from(bodyText, 'utf16le') : Buffer.from(bodyText, 'latin1');
  const combined = new Uint8Array(512 + dir.length + 16 + body.length);
  combined.set(header, 0);
  combined.set(dir, 512);
  combined.set(body, 512 + dir.length + 16);
  return combined;
}

describe('Sovereign Suite Integration — Universal Intake', () => {
  it('ingests CSV and OFX bank feeds cleanly', async () => {
    const csv = enc('Date,Description,Amount\n2026-03-01,Acme Hosting,-49.99\n2026-03-02,Client Retainer,1500.00\n');
    const csvRes = await ingestUniversalFile(csv, 'march-bank.csv');
    assert.equal(csvRes.kind, 'csv');
    assert.equal(csvRes.bankTransactions.length, 2);
    assert.equal(csvRes.fidelityScore, 100);
    assert.equal(csvRes.reviewTier, 'clean');

    const ofx = enc(
      'OFXHEADER:100\n<OFX><BANKMSGSRSV1><STMTTRNRS><STMTRS><BANKTRANLIST>' +
      '<STMTTRN><TRNTYPE>DEBIT<DTPOSTED>20260305<TRNAMT>-125.50<FITID>FIT-1<NAME>Office Depot</STMTTRN>' +
      '</BANKTRANLIST></STMTRS></STMTTRNRS></BANKMSGSRSV1></OFX>',
    );
    const ofxRes = await ingestUniversalFile(ofx, 'march.qfx');
    assert.equal(ofxRes.kind, 'ofx');
    assert.equal(ofxRes.bankTransactions.length, 1);
    assert.equal(ofxRes.bankTransactions[0]?.amountCents, -12550n);
  });

  it('extracts balanced PDF bank statements (uncompressed, FlateDecode, and TJ arrays)', async () => {
    const pdf = makeSimplePdf([
      'Opening Balance: $1,000.00',
      '2026-03-01 Client Deposit 500.00 1,500.00',
      '03/02/2026 Rent Payment -200.00 1,300.00',
      'Closing Balance: $1,300.00',
    ], true);
    const res = await ingestUniversalFile(pdf, 'bank-march.pdf');
    assert.equal(res.kind, 'pdf');
    assert.equal(res.pdfStatement?.balanced, true);
    assert.equal(res.pdfStatement?.discrepancyCents, 0n);
    assert.equal(res.bankTransactions.length, 2);
    assert.equal(res.fidelityScore, 95);

    const tjPdf = enc('%PDF-1.4\n[(Opening ) (Balance: 100.00)] TJ\n[(Closing Balance: 100.00)] TJ\n%%EOF');
    const txt = extractBuiltInPdfText(tjPdf);
    assert.match(txt, /Opening Balance: 100\.00/);
    assert.equal(parseCurrencyCents('(12.34)'), -1234n);
    assert.equal(parseCurrencyCents('not-a-number'), null);
    assert.equal(parsePdfBankStatement(txt).balanced, true);
  });

  it('extracts OOXML .docx, .xlsx, and .pptx with deterministic fidelityScore and reviewFlags', async () => {
    const docx = writeZip([
      { name: 'word/document.xml', data: enc('<w:document><w:body><w:p><w:r><w:t>Engagement &amp; Scope &#38; &#x26;</w:t></w:r><w:ins><w:t>Amended</w:t></w:ins></w:p></w:body></w:document>') },
      { name: 'word/comments.xml', data: enc('<w:comments/>') },
    ]);
    const docxRes = await ingestUniversalFile(docx, 'engagement.docx');
    assert.equal(docxRes.kind, 'docx');
    assert.match(docxRes.sanitizedText, /Engagement & Scope & &/);
    assert.ok(docxRes.reviewFlags.some((f) => f.code === 'ooxml_tracked_changes'));
    assert.ok(docxRes.reviewFlags.some((f) => f.code === 'ooxml_comments_present'));
    assert.equal(docxRes.reviewTier, 'review_required');

    const xlsx = writeZip([
      { name: 'xl/workbook.xml', data: enc('<workbook><sheets><sheet name="Summary" state="hidden"/></sheets></workbook>') },
      { name: 'xl/sharedStrings.xml', data: enc('<sst><si><t>Vendor</t></si><si><t>Acme</t></si></sst>') },
      { name: 'xl/comments1.xml', data: enc('<comments/>') },
      { name: 'xl/worksheets/sheet1.xml', data: enc('<worksheet><sheetData><row><c t="s"><v>0</v></c><c t="inlineStr"><is><t>Total</t></is></c></row><row><c t="s"><v>1</v></c><c><f>SUM(B1:B1)</f><v>450</v></c></row></sheetData><mergeCells count="1"/></worksheet>') },
    ]);
    const xlsxRes = await ingestUniversalFile(xlsx, 'schedule.xlsx');
    assert.equal(xlsxRes.kind, 'xlsx');
    assert.equal(xlsxRes.tables.length, 1);
    assert.equal(xlsxRes.tables[0]?.rows[1]?.[0], 'Acme');
    assert.ok(xlsxRes.reviewFlags.some((f) => f.code === 'ooxml_hidden_sheet'));
    assert.ok(xlsxRes.reviewFlags.some((f) => f.code === 'ooxml_formulas_present'));
    assert.ok(xlsxRes.reviewFlags.some((f) => f.code === 'ooxml_merged_cells'));

    const pptx = writeZip([
      { name: 'ppt/presentation.xml', data: enc('<p:presentation/>') },
      { name: 'ppt/slides/slide1.xml', data: enc('<p:sld><a:t>Q1 Board Review</a:t></p:sld>') },
      { name: 'ppt/notesSlides/notesSlide1.xml', data: enc('<p:notes/>') },
    ]);
    const pptxRes = await ingestUniversalFile(pptx, 'deck.pptx');
    assert.equal(pptxRes.kind, 'pptx');
    assert.match(pptxRes.sanitizedText, /Q1 Board Review/);
    assert.ok(pptxRes.reviewFlags.some((f) => f.code === 'ooxml_speaker_notes'));
  });

  it('extracts legacy OLE2 .doc, .xls, .ppt and plain text', async () => {
    const doc = makeMinimalOle2('WordDocument', 'Legacy CPA Memo 2026', true);
    const docRes = await ingestUniversalFile(doc, 'memo.doc');
    assert.equal(docRes.kind, 'doc');
    assert.match(docRes.sanitizedText, /Legacy CPA Memo 2026/);
    assert.equal(docRes.fidelityScore, 75);

    const xls = makeMinimalOle2('Workbook', 'Depreciation Schedule 12500');
    const xlsRes = await ingestUniversalFile(xls, 'assets.xls');
    assert.equal(xlsRes.kind, 'xls');
    assert.match(xlsRes.sanitizedText, /Depreciation Schedule/);

    const txtRes = await ingestUniversalFile(enc('Plain workpaper note for audit'), 'notes.txt');
    assert.equal(txtRes.kind, 'text');
    assert.equal(txtRes.fidelityScore, 95);
  });
});

describe('Sovereign Suite Integration — Router, Binder RAG, Tax Bridge & Delegation', () => {
  it('routes local-first and supports pinned HTTPS BYOK fallback', async () => {
    const local = await selectModelRoute({
      task: 'categorize bank feed',
      requiredTier: 1,
      requiredCapabilities: ['text', 'math-accounting'],
      allowByokFallback: false,
      airgapPolicy: { allowRemoteByok: false },
      profiles: DEFAULT_LOCAL_PROFILES,
    });
    assert.equal(local.selectedProfileId, 'local-ollama-default');
    assert.equal(local.airgapMode, 'local-only');
    assert.equal(local.zeroTelemetry, true);

    const byok = await selectModelRoute({
      task: 'complex partnership allocation',
      requiredTier: 3,
      requiredCapabilities: ['text'],
      allowByokFallback: true,
      airgapPolicy: { allowRemoteByok: true, byokEndpointOrigin: 'https://api.example.com' },
      profiles: [
        ...DEFAULT_LOCAL_PROFILES,
        {
          id: 'byok-frontier',
          provider: 'openai-compatible',
          model: 'frontier-1',
          tier: 3,
          endpointUrl: 'https://api.example.com/v1/chat',
          capabilities: ['text', 'math-accounting'],
          budgets: { maxTokens: 4096, timeoutMs: 15000, maxRetries: 1, maxCostUsd: 0.5 },
        },
      ],
    });
    assert.equal(byok.selectedProfileId, 'byok-frontier');
    assert.equal(byok.airgapMode, 'pinned-byok');
  });

  it('indexes and searches client binder with hybrid BM25 + exact-phrase citations', () => {
    const idx = new ClientBinderIndex();
    idx.addDocument({
      docId: 'doc-1',
      sourceFile: 'lease-2026.pdf',
      pageOrSheet: 'page-2',
      kind: 'pdf',
      text: 'Monthly office lease payment to Riverfront Properties LLC is $2,400 due on the first.\n\nSecurity deposit held in escrow.',
    });
    idx.addDocument({
      docId: 'doc-2',
      sourceFile: 'utilities.csv',
      pageOrSheet: 'csv',
      kind: 'csv',
      text: '2026-03-01 Electric utility payment 185.00',
    });
    assert.ok(idx.size >= 2);
    const hits = idx.search('Riverfront Properties');
    assert.equal(hits[0]?.docId, 'doc-1');
    assert.equal(hits[0]?.sourceFile, 'lease-2026.pdf');
    assert.equal(hits[0]?.sha256.length, 64);
    assert.equal(idx.search('').length, 0);
  });

  it('builds 1-click Tax Export Bridge with TXF v042 preview and Schedule C rollup', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'sa-suite-tax-'));
    try {
      const books = Books.create(join(dir, 'books.sqlite'), { name: '=Evil Co' });
      books.addActor({ handle: 'cpa', kind: 'human', displayName: 'CPA' }, 'system');
      books.addAccount({ number: '1000', name: 'Cash', class: 'A' }, 'cpa');
      books.addAccount({ number: '4000', name: 'Consulting Revenue', class: 'R' }, 'cpa');
      books.addAccount({ number: '6100', name: 'Software Expense', class: 'X' }, 'cpa');
      const srcFile = join(dir, 'receipt.txt');
      writeFileSync(srcFile, 'Client fee & cloud bill');
      const src = books.addSource({ path: srcFile, provenance: 'client' }, 'cpa');
      const p1 = books.propose({ date: '2026-03-01', memo: 'Client fee', cites: [{ source: src.displayNo }], lines: [{ account: '1000', amountCents: 250000n }, { account: '4000', amountCents: -250000n }] }, 'cpa');
      const s1 = `proposal:${p1.id}`;
      books.sign({ subject: s1, role: 'approver', statement: 'OK', contentHash: books.subject(s1).contentHash }, 'cpa');
      books.post(p1.id, 'cpa');
      const p2 = books.propose({ date: '2026-03-05', memo: 'Cloud bill', cites: [{ source: src.displayNo }], lines: [{ account: '6100', amountCents: 15000n }, { account: '1000', amountCents: -15000n }] }, 'cpa');
      const s2 = `proposal:${p2.id}`;
      books.sign({ subject: s2, role: 'approver', statement: 'OK', contentHash: books.subject(s2).contentHash }, 'cpa');
      books.post(p2.id, 'cpa');

      const bridge = await buildTaxExportBridge(books, { taxYear: 2026 });
      assert.equal(bridge.sealSha256.length, 64);
      assert.match(bridge.txfPreview, /^V042/m);
      assert.match(bridge.txfPreview, /A'=Evil Co/); // FM-016 neutralized
      assert.equal(bridge.scheduleCSummary.length, 2);

      const binder = buildBooksBinderIndex(books);
      assert.ok(binder.search('Cloud bill').length >= 1);
      books.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('probes suite status in built-in and simulated delegated modes', async () => {
    const builtIn = await probeSuiteStatus();
    assert.equal(builtIn.length, 8);
    assert.ok(builtIn.every((p) => p.builtIn && p.mode === 'built-in'));
    const simulated = await probeSuiteStatus((name) => Promise.resolve(name === 'sovereign-rag'));
    assert.equal(simulated.find((p) => p.name === 'sovereign-rag')?.mode, 'delegated');
    assert.equal(await tryLoadSiblingModule(''), null);
  });
});

describe('Sovereign Suite Integration — CLI & sa ui Live Endpoints', () => {
  it('runs sa ingest, sa search, and sa suite-status via CLI', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'sa-suite-cli-'));
    try {
      const csvFile = join(dir, 'feed.csv');
      writeFileSync(csvFile, 'Date,Description,Amount\n2026-03-01,Stripe Payout,400.00\n');
      const booksPath = join(dir, 'books.sqlite');
      const books = Books.create(booksPath, { name: 'CLI Suite Co' });
      books.addActor({ handle: 'owner', kind: 'human', displayName: 'Owner' }, 'system');
      books.addAccount({ number: '1000', name: 'Cash', class: 'A' }, 'owner');
      books.addAccount({ number: '4000', name: 'Revenue', class: 'R' }, 'owner');
      const src = books.addSource({ path: csvFile, provenance: 'client' }, 'owner');
      books.propose({ date: '2026-03-01', memo: 'Stripe Payout Retainer', cites: [{ source: src.displayNo }], lines: [{ account: '1000', amountCents: 40000n }, { account: '4000', amountCents: -40000n }] }, 'owner');
      books.close();

      const out: string[] = [];
      const err: string[] = [];
      const io = { out: (s: string) => { out.push(s); }, err: (s: string) => { err.push(s); }, interactive: false, prompt: () => Promise.resolve('') };

      assert.equal(await main(['ingest', csvFile, '--json'], io), 0);
      assert.equal(JSON.parse(out.pop()!).kind, 'csv');
      assert.equal(await main(['ingest', csvFile], io), 0);
      assert.equal(await main(['suite-status', '--json'], io), 0);
      assert.equal(JSON.parse(out.pop()!).packages.length, 8);
      assert.equal(await main(['suite-status'], io), 0);
      assert.equal(await main(['search', 'Stripe', '--books', booksPath, '--json'], io), 0);
      assert.ok(JSON.parse(out.pop()!).totalHits >= 1);
      assert.equal(await main(['search', 'Stripe', '--books', booksPath], io), 0);
      assert.equal(await main(['search', 'NoSuchThingXYZ', '--books', booksPath], io), 0);
      assert.equal(await main(['ingest'], io), 2);
      assert.equal(await main(['search', '--books', booksPath], io), 2);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('serves universal ingest, binder search, suite status, and tax handoff on sa ui', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'sa-suite-ui-'));
    const booksPath = join(dir, 'books.sqlite');
    const books = Books.create(booksPath, { name: 'UI Suite Co' });
    books.addActor({ handle: 'owner', kind: 'human', displayName: 'Owner' }, 'system');
    books.close();

    const srv = await startSaUiServer({ dir, booksPath, port: 0 });
    try {
      const txHtml = await (await fetch(`${srv.url}/transactions`)).text();
      assert.match(txHtml, /data-testid="universal-file-input"/);
      assert.match(txHtml, /data-testid="btn-universal-ingest"/);
      assert.ok(!/\sonclick=|\sstyle=/.test(txHtml));

      const firmHtml = await (await fetch(`${srv.url}/firm`)).text();
      assert.match(firmHtml, /data-testid="binder-search-input"/);
      assert.match(firmHtml, /data-testid="btn-tax-handoff"/);
      assert.match(firmHtml, /data-testid="suite-status-panel"/);
      assert.ok(!/\sonclick=|\sstyle=/.test(firmHtml));

      const pdf = makeSimplePdf([
        'Opening Balance: $500.00',
        '2026-03-10 Vendor Acme -100.00 400.00',
        'Closing Balance: $400.00',
      ]);
      const ingestResp = await fetch(`${srv.url}/api/ingest/universal`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Sovereign-CSRF': srv.csrfToken, Origin: srv.url },
        body: JSON.stringify({ filename: 'march-stmt.pdf', contentBase64: Buffer.from(pdf).toString('base64') }),
      });
      assert.equal(ingestResp.status, 201);
      const ingestJson = (await ingestResp.json()) as { kind: string; pdfBalanced: boolean; proposalCount: number };
      assert.equal(ingestJson.kind, 'pdf');
      assert.equal(ingestJson.pdfBalanced, true);
      assert.equal(ingestJson.proposalCount, 1);

      const searchResp = await fetch(`${srv.url}/api/binder/search?q=Vendor+Acme`);
      assert.equal(searchResp.status, 200);
      const searchJson = (await searchResp.json()) as { totalHits: number };
      assert.ok(searchJson.totalHits >= 1);

      const statusResp = await fetch(`${srv.url}/api/suite/status`);
      assert.equal(statusResp.status, 200);
      const statusJson = (await statusResp.json()) as { packages: unknown[] };
      assert.equal(statusJson.packages.length, 8);

      const taxResp = await fetch(`${srv.url}/api/tax/handoff`);
      assert.equal(taxResp.status, 200);
      const taxJson = (await taxResp.json()) as { sealSha256: string; txfPreview: string };
      assert.equal(taxJson.sealSha256.length, 64);
      assert.match(taxJson.txfPreview, /^V042/m);
    } finally {
      await srv.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});


describe('Sovereign Suite Integration — Branch & Edge Coverage', () => {
  it('covers long-chunk binder search, snippet windows, and empty/non-matching queries', () => {
    const idx = new ClientBinderIndex();
    const longPara = 'Alpha '.repeat(80) + 'NeedleTargetPhrase ' + 'Beta '.repeat(80);
    idx.addDocument({
      docId: 'long-1',
      sourceFile: 'big.txt',
      pageOrSheet: 'p1',
      kind: 'text',
      text: `${longPara}\n\nSecond paragraph with Gamma accounting audit workpaper details.`,
    });
    assert.ok(idx.size >= 2);
    const hitMid = idx.search('NeedleTargetPhrase', 5);
    assert.equal(hitMid.length, 1);
    assert.match(hitMid[0]?.snippet ?? '', /NeedleTargetPhrase/);
    const hitFallback = idx.search('Gamma', 5);
    assert.equal(hitFallback.length, 1);
    assert.equal(idx.search('!!!').length, 0);
    assert.equal(idx.search('NoSuchTokenAtAll').length, 0);
  });

  it('covers legacy .ppt, empty OLE2, plain ZIP, offset PDF polyglot, and tryLoadSiblingModule success', async () => {
    const ppt = makeMinimalOle2('PowerPoint Document', 'Quarterly Board Deck 2026');
    const pptRes = await ingestUniversalFile(ppt, 'board.ppt');
    assert.equal(pptRes.kind, 'ppt');
    assert.match(pptRes.sanitizedText, /Quarterly Board Deck/);

    const emptyOle = new Uint8Array(512);
    emptyOle.set([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1], 0);
    new DataView(emptyOle.buffer).setUint16(30, 9, true);
    const emptyRes = await ingestUniversalFile(emptyOle, 'empty.ppt');
    assert.equal(emptyRes.kind, 'ppt');
    assert.equal(emptyRes.fidelityScore, 35);
    assert.ok(emptyRes.reviewFlags.some((f) => f.code === 'legacy_empty_extraction'));

    const plainZip = writeZip([{ name: 'readme.txt', data: enc('hello') }]);
    const zipRes = await ingestUniversalFile(plainZip, 'archive.zip');
    assert.equal(zipRes.kind, 'unknown');

    const offsetPdf = enc('JUNK_PREFIX%PDF-1.4\n(Hello) Tj\n%%EOF');
    const offsetRes = await ingestUniversalFile(offsetPdf, 'shifted.pdf');
    assert.equal(offsetRes.sniff.polyglot, true);

    const loaded = await tryLoadSiblingModule('node:path');
    assert.ok(loaded !== null);
  });

  it('covers model router multi-candidate ranking, tie-breaking, and invalid task/URL paths', async () => {
    const decision = await selectModelRoute({
      task: 'reconcile ledger',
      requiredTier: 0,
      requiredCapabilities: ['text'],
      allowByokFallback: true,
      airgapPolicy: { allowRemoteByok: true, byokEndpointOrigin: 'https://api.example.com' },
      profiles: [
        {
          id: 'remote-z',
          provider: 'openai-compatible',
          model: 'm-z',
          tier: 2,
          endpointUrl: 'https://api.example.com/v1',
          capabilities: ['text'],
          budgets: { maxTokens: 2048, timeoutMs: 5000, maxRetries: 0, maxCostUsd: 0.1 },
        },
        {
          id: 'local-b',
          provider: 'ollama',
          model: 'm-b',
          tier: 1,
          endpointUrl: 'http://127.0.0.1:11434/v1',
          capabilities: ['text'],
          budgets: { maxTokens: 2048, timeoutMs: 5000, maxRetries: 0, maxCostUsd: 0 },
        },
        {
          id: 'local-a',
          provider: 'ollama',
          model: 'm-a',
          tier: 1,
          endpointUrl: 'http://127.0.0.1:11434/v1',
          capabilities: ['text'],
          budgets: { maxTokens: 2048, timeoutMs: 5000, maxRetries: 0, maxCostUsd: 0 },
        },
        {
          id: 'bad-url',
          provider: 'custom',
          model: 'bad',
          tier: 1,
          endpointUrl: 'not a valid url',
          capabilities: ['text'],
          budgets: { maxTokens: 2048, timeoutMs: 5000, maxRetries: 0, maxCostUsd: 0 },
        },
      ],
    });
    assert.equal(decision.selectedProfileId, 'local-a');
    assert.ok(decision.fallbackChain.includes('local-b'));

    await assert.rejects(
      () => selectModelRoute({
        task: '   ',
        requiredTier: 0,
        requiredCapabilities: ['text'],
        allowByokFallback: false,
        airgapPolicy: { allowRemoteByok: false },
        profiles: DEFAULT_LOCAL_PROFILES,
      }),
      /non-empty/,
    );
  });

  it('covers sa ui suite API error paths (no books, missing base64, rejected file, non-bank text)', async () => {
    const emptyDir = mkdtempSync(join(tmpdir(), 'sa-suite-nobooks-'));
    const srvEmpty = await startSaUiServer({ dir: emptyDir, port: 0 });
    try {
      const r1 = await fetch(`${srvEmpty.url}/api/ingest/universal`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Sovereign-CSRF': srvEmpty.csrfToken, Origin: srvEmpty.url },
        body: JSON.stringify({ filename: 'a.txt', contentBase64: 'aGk=' }),
      });
      assert.equal(r1.status, 400);
      assert.equal((await fetch(`${srvEmpty.url}/api/binder/search?q=hi`)).status, 400);
      assert.equal((await fetch(`${srvEmpty.url}/api/tax/handoff`)).status, 400);
    } finally {
      await srvEmpty.close();
      rmSync(emptyDir, { recursive: true, force: true });
    }

    const dir = mkdtempSync(join(tmpdir(), 'sa-suite-err-'));
    const booksPath = join(dir, 'books.sqlite');
    const b = Books.create(booksPath, { name: 'Err Co' });
    b.close();
    const srv = await startSaUiServer({ dir, booksPath, port: 0 });
    try {
      const missingB64 = await fetch(`${srv.url}/api/ingest/universal`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Sovereign-CSRF': srv.csrfToken, Origin: srv.url },
        body: JSON.stringify({ filename: 'a.txt' }),
      });
      assert.equal(missingB64.status, 400);

      const badFile = await fetch(`${srv.url}/api/ingest/universal`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Sovereign-CSRF': srv.csrfToken, Origin: srv.url },
        body: JSON.stringify({ filename: '../evil.csv', contentBase64: 'aGk=' }),
      });
      assert.equal(badFile.status, 400);

      const txtOk = await fetch(`${srv.url}/api/ingest/universal`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Sovereign-CSRF': srv.csrfToken, Origin: srv.url },
        body: JSON.stringify({ filename: 'memo.txt', contentBase64: Buffer.from('Board minutes 2026').toString('base64') }),
      });
      assert.equal(txtOk.status, 201);
    } finally {
      await srv.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('covers extractBuiltInPdfText invalid/oversized bounds', () => {
    assert.throws(() => extractBuiltInPdfText(enc('%PDF-1.4'), Number.NaN), /finite/);
    assert.throws(() => extractBuiltInPdfText(enc('%PDF-1.4\n12345'), 5), /exceeds limit/);
  });

  it('covers clean OOXML/PDF/binder/tax-bridge/universal branch paths', async () => {
    const cleanDocx = writeZip([{ name: 'word/document.xml', data: enc('<w:document><w:body><w:p><w:t>Clean &unknown; &#xZZ;</w:t></w:p></w:body></w:document>') }]);
    const dRes = await ingestUniversalFile(cleanDocx, 'clean.docx');
    assert.equal(dRes.reviewTier, 'clean');

    const cleanXlsx = writeZip([
      { name: 'xl/workbook.xml', data: enc('<workbook/>') },
      { name: 'xl/worksheets/sheet1.xml', data: enc('<worksheet><sheetData><row><c/><c t="s"><v>99</v></c><c><v>42</v></c></row></sheetData></worksheet>') },
    ]);
    const xRes = await ingestUniversalFile(cleanXlsx, 'clean.xlsx');
    assert.equal(xRes.reviewTier, 'clean');

    const cleanPptx = writeZip([
      { name: 'ppt/presentation.xml', data: enc('<p:presentation/>') },
      { name: 'ppt/slides/slide1.xml', data: enc('<p:sld></p:sld>') },
    ]);
    const pRes = await ingestUniversalFile(cleanPptx, 'clean.pptx');
    assert.equal(pRes.reviewTier, 'clean');

    const noBalStmt = parsePdfBankStatement('2026-03-01 Coffee Shop -4.50\nUnparsed header line\n');
    assert.equal(noBalStmt.balanced, false);
    assert.equal(noBalStmt.rows.length, 1);

    const begEnd = parsePdfBankStatement('Beginning Balance: 100.00\n2026-03-01 Fee -10.00\nEnding Balance: 90.00');
    assert.equal(begEnd.balanced, true);

    const csvMismatch = await ingestUniversalFile(enc('Date,Description,Amount\n2026-03-01,Test,10.00\n'), 'wrong.pdf');
    assert.equal(csvMismatch.sniff.extensionMismatch, true);
    const ofxMismatch = await ingestUniversalFile(
      enc('OFXHEADER:100\n<OFX><STMTTRN><DTPOSTED>20260301<TRNAMT>10.00<FITID>1<MEMO>MemoOnly</STMTTRN></OFX>'),
      'wrong.csv',
    );
    assert.equal(ofxMismatch.sniff.extensionMismatch, true);
    const txtMismatch = await ingestUniversalFile(enc('Just plain text'), 'wrong.pdf');
    assert.equal(txtMismatch.sniff.extensionMismatch, true);

    const idx = new ClientBinderIndex();
    assert.equal(idx.addDocument({ docId: 'e1', sourceFile: 'a.txt', pageOrSheet: 'p1', kind: 'text', text: '   ' }), 0);
    idx.addDocument({ docId: 'e2', sourceFile: 'b.txt', pageOrSheet: 'p1', kind: 'text', text: '!!!' });
    idx.addDocument({ docId: 'e3', sourceFile: 'c.txt', pageOrSheet: 'p1', kind: 'text', text: 'Tax workpaper alpha' });
    assert.equal(idx.search('alpha', Number.NaN).length, 1);

    const dir = mkdtempSync(join(tmpdir(), 'sa-suite-asof-'));
    try {
      const books = Books.create(join(dir, 'books.sqlite'), { name: 'AsOf Co' });
      const bridge = await buildTaxExportBridge(books, { asOf: '2026-12-31' });
      assert.equal(bridge.sealSha256.length, 64);
      const bi = buildBooksBinderIndex(books, [{ docId: 'x1', sourceFile: 'x.txt', pageOrSheet: 'p1', kind: 'text', text: 'Extra note' }]);
      assert.equal(bi.search('Extra').length, 1);
      books.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('covers extra sniff magics, currency formats, and review tier branches for cross-platform branch margin', () => {
    assert.equal(parseCurrencyCents('+42'), 4200n);
    assert.equal(parseCurrencyCents('12.5'), 1250n);
    assert.equal(sniffFileBuffer(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]), 'photo.jpg').kind, 'unknown');
    assert.equal(sniffFileBuffer(new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61]), 'anim.gif').kind, 'unknown');
    assert.equal(sniffFileBuffer(new Uint8Array([0xfe, 0xed, 0xfa, 0xcf, 0x00]), 'bin').executableDisguised, true);
    assert.equal(parsePdfBankStatement('2026-03-01\t50.00').rows.length, 0);
    assert.equal(parsePdfBankStatement('Opening Balance: none\nClosing Balance: none').balanced, false);
    assert.equal(parsePdfBankStatement('2026-03-01\n2026-03-02 Desc 10.00').rows.length, 1);
    const unclosedPdf = enc('%PDF-1.4\n(unclosed literal\n[unclosed array\nstream\nno-end\n%%EOF');
    assert.equal(extractBuiltInPdfText(unclosedPdf), '');
  });
});
