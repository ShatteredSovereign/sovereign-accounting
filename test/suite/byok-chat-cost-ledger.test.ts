import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import {
  BYOK_COST_DISCLOSURE,
  BYOK_PROVIDER_REPORTED_DISCLOSURE,
  BudgetExceededError,
  BudgetGuard,
  ByokChatService,
  LocalRateTable,
  PASSTHROUGH_EXPORT_SCHEMA_VERSION,
  UsageCostLedger,
  exportPassThroughCsv,
  exportPassThroughJson,
  formatSafeCsvCell,
  invokeBuiltInByokProvider,
  resolveIntentRoute,
  type ByokProviderId,
} from '../../src/suite/byok/index.ts';
import { startSaUiServer } from '../../src/ui/server.ts';

function makeTempDir(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

describe('Tiered 6-Provider BYOK Assistant & Client Pass-Through Cost Accounting', () => {
  it('routes all 6 providers with Tier 1 ceiling for support-qa and clean escalation for heavy tasks', () => {
    const providers: readonly ByokProviderId[] = ['openai', 'openrouter', 'anthropic', 'xai', 'gemini', 'ollama'];
    for (const provider of providers) {
      const qa = resolveIntentRoute({ provider, intent: 'support-qa', escalateRequested: true });
      assert.equal(qa.provider, provider);
      assert.equal(qa.tier, 1);
      assert.equal(qa.tierCeiling, 1);
      assert.equal(qa.escalated, false);

      const bulk = resolveIntentRoute({ provider, intent: 'bulk-extraction' });
      assert.equal(bulk.tier, 2);
      assert.equal(bulk.escalated, true);

      const tax = resolveIntentRoute({ provider, intent: 'tax-research' });
      assert.equal(tax.tier, 3);
      assert.equal(tax.escalated, true);
    }
    assert.throws(() => resolveIntentRoute({ provider: 'bad' as ByokProviderId, intent: 'support-qa' }));
    assert.throws(() => resolveIntentRoute({ provider: 'openai', intent: 'bad' as 'support-qa' }));
  });

  it('computes estimated vs provider-reported costs in editable LocalRateTable and rejects invalid/prototype inputs', () => {
    const dir = makeTempDir('sov-byok-rates-');
    try {
      const table = new LocalRateTable(dir);
      const custom = table.setRate({
        provider: 'openai',
        model: 'gpt-4o-mini',
        inputMicroCentsPer1M: 20_000_000,
        outputMicroCentsPer1M: 80_000_000,
        cachedInputMicroCentsPer1M: 10_000_000,
      });
      assert.equal(custom.inputMicroCentsPer1M, 20_000_000);

      // Reload from disk verifies atomic persistence
      const reloaded = new LocalRateTable(dir);
      const est = reloaded.computeCost({
        provider: 'openai',
        model: 'gpt-4o-mini',
        inputTokens: 1_000_000,
        outputTokens: 500_000,
        cachedInputTokens: 500_000,
      });
      assert.equal(est.costSource, 'estimated');
      assert.equal(est.disclosure, BYOK_COST_DISCLOSURE);
      // 500k uncached * 20M + 500k cached * 10M + 500k out * 80M = 55M micro-cents = 55 cents
      assert.equal(est.costMicroCents, 55_000_000);
      assert.equal(est.costCents, 55);

      const reported = reloaded.computeCost({
        provider: 'openrouter',
        model: 'openai/gpt-4o-mini',
        inputTokens: 1000,
        outputTokens: 500,
        providerReportedCostUsd: 0.0125,
      });
      assert.equal(reported.costSource, 'provider-reported');
      assert.equal(reported.disclosure, BYOK_PROVIDER_REPORTED_DISCLOSURE);
      assert.equal(reported.costCents, 1.25);

      // Fallback rate for unknown model on valid provider
      const fallback = reloaded.getRate('xai', 'grok-unlisted');
      assert.equal(fallback.provider, 'xai');

      // Adversarial guards (FM-014, FM-029)
      assert.throws(() =>
        reloaded.setRate({
          provider: 'openai',
          model: '__proto__',
          inputMicroCentsPer1M: 1,
          outputMicroCentsPer1M: 1,
          cachedInputMicroCentsPer1M: 0,
        }),
      );
      assert.throws(() =>
        reloaded.setRate({
          provider: 'openai',
          model: 'gpt-4o',
          inputMicroCentsPer1M: Number.NaN,
          outputMicroCentsPer1M: 1,
          cachedInputMicroCentsPer1M: 0,
        }),
      );
      assert.throws(() =>
        reloaded.setRate({
          provider: 'invalid' as ByokProviderId,
          model: 'x',
          inputMicroCentsPer1M: 1,
          outputMicroCentsPer1M: 1,
          cachedInputMicroCentsPer1M: 0,
        }),
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('enforces fail-closed BudgetGuard on zero-budget, over-cap, NaN, and UTC day rollover', () => {
    assert.throws(() => new BudgetGuard({ sessionCapCents: Number.NaN }));
    assert.throws(() => new BudgetGuard({ dailyCapCents: -1 }));

    // Zero-budget cap fails closed before any non-free call
    const zeroGuard = new BudgetGuard({ sessionCapCents: 0, dailyCapCents: 100 });
    assert.throws(() => { zeroGuard.assertWithinBudget(1); }, BudgetExceededError);

    let nowMs = Date.parse('2026-12-25T23:59:00.000Z');
    const guard = new BudgetGuard({ sessionCapCents: 100, dailyCapCents: 50, now: () => nowMs });
    guard.assertWithinBudget(40_000_000);
    guard.recordSpend(40_000_000);
    // Daily cap is 50c; adding 20c exceeds daily cap
    assert.throws(() => { guard.assertWithinBudget(20_000_000); }, (err: unknown) => {
      return err instanceof BudgetExceededError && err.window === 'daily';
    });

    // Roll over UTC day -> daily resets while session retains 40c
    nowMs = Date.parse('2026-12-26T00:01:00.000Z');
    const snap = guard.getSnapshot();
    assert.equal(snap.dailySpentCents, 0);
    assert.equal(snap.sessionSpentCents, 40);
    // Session cap is 100c; adding 70c exceeds session cap
    assert.throws(() => { guard.assertWithinBudget(70_000_000); }, (err: unknown) => {
      return err instanceof BudgetExceededError && err.window === 'session';
    });
  });

  it('neutralizes CSV formula injection (FM-016) and exports pass-through JSON/CSV with disclosure', () => {
    const dir = makeTempDir('sov-byok-ledger-');
    try {
      const ledger = new UsageCostLedger(dir);
      ledger.record({
        clientId: '=HYPERLINK("http://evil")',
        engagementId: '  +cmd|test',
        provider: 'openai',
        model: 'gpt-4o-mini',
        intent: 'support-qa',
        tier: 1,
        inputTokens: 1000,
        outputTokens: 500,
        costMicroCents: 500_000,
        costSource: 'estimated',
        disclosure: BYOK_COST_DISCLOSURE,
      });
      ledger.record({
        clientId: 'acme-llc',
        engagementId: '2026-tax',
        provider: 'openrouter',
        model: 'openai/gpt-4o-mini',
        intent: 'bulk-extraction',
        tier: 2,
        inputTokens: 2000,
        outputTokens: 1000,
        costMicroCents: 1_500_000,
        costSource: 'provider-reported',
        disclosure: BYOK_PROVIDER_REPORTED_DISCLOSURE,
      });

      const reloaded = new UsageCostLedger(dir);
      const all = reloaded.list();
      assert.equal(all.length, 2);
      assert.equal(reloaded.list({ clientId: 'acme-llc' }).length, 1);
      assert.equal(reloaded.list({ costSource: 'provider-reported' }).length, 1);
      assert.equal(reloaded.list({ provider: 'openai' }).length, 1);
      assert.equal(reloaded.list({ engagementId: '2026-tax' }).length, 1);

      const json = exportPassThroughJson(all);
      assert.equal(json.schemaVersion, PASSTHROUGH_EXPORT_SCHEMA_VERSION);
      assert.equal(json.disclosure, BYOK_COST_DISCLOSURE);
      assert.equal(json.entryCount, 2);
      assert.equal(json.estimatedCostCents, 0.5);
      assert.equal(json.providerReportedCostCents, 1.5);
      assert.equal(json.totalCostCents, 2);
      assert.equal(json.rollups.length, 2);

      const csv = exportPassThroughCsv(all);
      assert.ok(csv.includes("'=HYPERLINK"));
      assert.ok(csv.includes("'+cmd|test"));
      assert.equal(formatSafeCsvCell('  +cmd|test'), "'  +cmd|test");
      assert.equal(formatSafeCsvCell('-1+2'), "'-1+2");
      assert.equal(formatSafeCsvCell('@SUM(A1)'), "'@SUM(A1)");
      assert.equal(formatSafeCsvCell('\t=evil'), "'\t=evil");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('exercises built-in HTTP provider adapters against local mock endpoints', async () => {
    const server = createServer((req, res) => {
      const url = req.url ?? '/';
      res.setHeader('Content-Type', 'application/json');
      if (url === '/openai') {
        res.end(JSON.stringify({
          choices: [{ message: { content: 'OpenAI reply' } }],
          usage: { prompt_tokens: 120, completion_tokens: 40, prompt_tokens_details: { cached_tokens: 20 }, cost: 0.002 },
        }));
        return;
      }
      if (url === '/anthropic') {
        res.end(JSON.stringify({
          content: [{ text: 'Anthropic reply' }],
          usage: { input_tokens: 200, output_tokens: 50, cache_read_input_tokens: 10 },
        }));
        return;
      }
      if (url.includes(':generateContent')) {
        res.end(JSON.stringify({
          candidates: [{ content: { parts: [{ text: 'Gemini reply' }] } }],
          usageMetadata: { promptTokenCount: 90, candidatesTokenCount: 30, cachedContentTokenCount: 5 },
        }));
        return;
      }
      if (url === '/ollama') {
        res.end(JSON.stringify({
          message: { content: 'Ollama local reply' },
          prompt_eval_count: 150,
          eval_count: 60,
        }));
        return;
      }
      res.statusCode = 500;
      res.end('server boom');
    });
    await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve); });
    const port = (server.address() as AddressInfo).port;
    const base = `http://127.0.0.1:${port}`;
    try {
      const oai = await invokeBuiltInByokProvider({
        provider: 'openrouter',
        model: 'openai/gpt-4o-mini',
        endpointUrl: `${base}/openai`,
        apiKey: 'test-key',
        systemPrompt: 'sys',
        prompt: 'hi',
        maxTokens: 128,
      });
      assert.equal(oai.text, 'OpenAI reply');
      assert.equal(oai.providerReportedCostUsd, 0.002);
      assert.equal(oai.cachedInputTokens, 20);

      const anth = await invokeBuiltInByokProvider({
        provider: 'anthropic',
        model: 'claude-3-5-haiku-latest',
        endpointUrl: `${base}/anthropic`,
        apiKey: 'test-key',
        systemPrompt: 'sys',
        prompt: 'hi',
        maxTokens: 128,
      });
      assert.equal(anth.text, 'Anthropic reply');
      assert.equal(anth.inputTokens, 200);

      const gem = await invokeBuiltInByokProvider({
        provider: 'gemini',
        model: 'gemini-2.5-flash',
        endpointUrl: `${base}/gemini`,
        apiKey: 'test-key',
        systemPrompt: 'sys',
        prompt: 'hi',
        maxTokens: 128,
      });
      assert.equal(gem.text, 'Gemini reply');
      assert.equal(gem.outputTokens, 30);

      const oll = await invokeBuiltInByokProvider({
        provider: 'ollama',
        model: 'qwen2.5:14b-instruct',
        endpointUrl: `${base}/ollama`,
        apiKey: '',
        systemPrompt: 'sys',
        prompt: 'hi',
        maxTokens: 128,
      });
      assert.equal(oll.text, 'Ollama local reply');
      assert.equal(oll.inputTokens, 150);

      await assert.rejects(() =>
        invokeBuiltInByokProvider({
          provider: 'openai',
          model: 'gpt-4o-mini',
          endpointUrl: `${base}/openai`,
          apiKey: '',
          systemPrompt: 'sys',
          prompt: 'hi',
          maxTokens: 128,
        }),
      );
      await assert.rejects(() =>
        invokeBuiltInByokProvider({
          provider: 'ollama',
          model: 'qwen2.5:14b-instruct',
          endpointUrl: `${base}/err`,
          apiKey: '',
          systemPrompt: 'sys',
          prompt: 'hi',
          maxTokens: 128,
        }),
      );
    } finally {
      server.close();
    }
  });

  it('wires ByokChatService through UI API endpoints with fail-closed zero-budget & never persists API key', async () => {
    const workDir = makeTempDir('sov-byok-ui-work-');
    const dataDir = makeTempDir('sov-byok-ui-data-');
    let adapterCalls = 0;
    const srv = await startSaUiServer({
      dir: workDir,
      dataDir,
      port: 0,
      byokAdapter: (call) => {
        adapterCalls += 1;
        return Promise.resolve({
          text: `Mock ${call.provider}/${call.model}: ${call.prompt}`,
          inputTokens: 1000,
          outputTokens: 500,
          ...(call.provider === 'openrouter' ? { providerReportedCostUsd: 0.004 } : {}),
        });
      },
    });
    const post = async (path: string, body: unknown) => {
      const res = await fetch(`${srv.url}${path}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Sovereign-CSRF': srv.csrfToken },
        body: JSON.stringify(body),
      });
      return { status: res.status, data: (await res.json()) as Record<string, unknown> };
    };
    try {
      // 1. Deterministic default chat works offline
      const detRes = await post('/api/byok/chat', { prompt: 'list modules', intent: 'support-qa', clientId: 'acme' });
      assert.equal(detRes.status, 200);
      assert.equal(detRes.data['mode'], 'deterministic');

      // 2. Remote provider without IRC 7216 ack fails closed
      const unack = await post('/api/byok/config', { provider: 'openai', apiKey: 'sk_test_secret_12345' });
      assert.equal(unack.status, 400);

      // 3. Configure OpenRouter with ack + API key (never written to disk!)
      const cfgRes = await post('/api/byok/config', {
        provider: 'openrouter',
        apiKey: 'sk_test_secret_12345',
        sessionCapCents: 100,
        dailyCapCents: 500,
        irc7216Acknowledged: true,
      });
      assert.equal(cfgRes.status, 200);
      const rawDiskCfg = readFileSync(join(dataDir, '.sovereign', 'byok-config.json'), 'utf8');
      assert.ok(!rawDiskCfg.includes('sk_test_secret_12345'));

      // 4. Support-qa stays at Tier 1; bulk-extraction escalates to Tier 2
      const chat1 = await post('/api/byok/chat', {
        prompt: 'What is our net income?',
        intent: 'support-qa',
        clientId: 'acme-llc',
        engagementId: '2026-q4',
        escalateRequested: true,
      });
      assert.equal(chat1.status, 200);
      assert.equal((chat1.data['route'] as Record<string, unknown>)['tier'], 1);
      assert.equal((chat1.data['cost'] as Record<string, unknown>)['costSource'], 'provider-reported');

      const chat2 = await post('/api/byok/chat', {
        prompt: 'Extract 50 bank statements',
        intent: 'bulk-extraction',
        clientId: 'acme-llc',
        engagementId: '2026-q4',
      });
      assert.equal(chat2.status, 200);
      assert.equal((chat2.data['route'] as Record<string, unknown>)['tier'], 2);

      // 5. Update rate table
      const rateRes = await post('/api/byok/rates', {
        provider: 'openai',
        model: 'gpt-4o-mini',
        inputMicroCentsPer1M: 15_000_000,
        outputMicroCentsPer1M: 60_000_000,
      });
      assert.equal(rateRes.status, 200);

      // 6. Zero-budget cap fails closed with 402 BEFORE calling adapter
      const callsBeforeZero = adapterCalls;
      await post('/api/byok/config', {
        provider: 'openai',
        sessionCapCents: 0,
        dailyCapCents: 500,
        irc7216Acknowledged: true,
      });
      const blocked = await post('/api/byok/chat', { prompt: 'Should fail closed', intent: 'support-qa' });
      assert.equal(blocked.status, 402);
      assert.equal(adapterCalls, callsBeforeZero);

      // 7. Export JSON & CSV
      const jsonRes = await fetch(`${srv.url}/api/byok/export?format=json&clientId=acme-llc`);
      assert.equal(jsonRes.status, 200);
      const exported = (await jsonRes.json()) as Record<string, unknown>;
      assert.equal(exported['schemaVersion'], PASSTHROUGH_EXPORT_SCHEMA_VERSION);
      assert.equal(exported['entryCount'], 2);

      const csvRes = await fetch(`${srv.url}/api/byok/export?format=csv`);
      assert.equal(csvRes.status, 200);
      const csvText = await csvRes.text();
      assert.ok(csvText.includes('cost_source,cost_cents,cost_usd,disclosure'));
      assert.ok(csvText.includes('provider-reported'));

      // 7b. Initialize books and render /settings with active BYOK usage + remote cloud warning
      await post('/api/setup', { tier: 'business', name: 'BYOK UI Co', ownerHandle: 'owner', ownerName: 'Owner' });
      const settingsHtml = await (await fetch(`${srv.url}/settings`)).text();
      assert.ok(settingsHtml.includes('acme-llc'));
      assert.ok(settingsHtml.includes('IRC § 7216 WARNING'));

      // 8. GET /api/byok/state
      const stateRes = await fetch(`${srv.url}/api/byok/state`);
      assert.equal(stateRes.status, 200);
      const stateJson = (await stateRes.json()) as Record<string, unknown>;
      assert.equal(stateJson['disclosure'], BYOK_COST_DISCLOSURE);
    } finally {
      await srv.close();
      rmSync(workDir, { recursive: true, force: true });
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it('rejects empty prompt and invalid intent on ByokChatService directly', async () => {
    const dir = makeTempDir('sov-byok-direct-');
    try {
      const svc = new ByokChatService({ dataDir: dir });
      await assert.rejects(() => svc.chat({ prompt: '   ' }));
      await assert.rejects(() => svc.chat({ prompt: 'hi', intent: 'bad' as 'support-qa' }));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('handles malformed provider payloads, missing keys, and API error branches cleanly', async () => {
    const server = createServer((req, res) => {
      res.setHeader('Content-Type', 'application/json');
      if (req.url === '/empty') { res.end(JSON.stringify({})); return; }
      if (req.url === '/nonobj') { res.end(JSON.stringify([1, 2, 3])); return; }
      res.end(JSON.stringify({ choices: [{ message: { content: 'ok' } }] }));
    });
    await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve); });
    const port = (server.address() as AddressInfo).port;
    const base = `http://127.0.0.1:${port}`;
    try {
      const emptyOai = await invokeBuiltInByokProvider({
        provider: 'openai', model: 'gpt-4o-mini', endpointUrl: `${base}/empty`,
        apiKey: 'k', systemPrompt: 's', prompt: 'p', maxTokens: 32,
      });
      assert.equal(emptyOai.text, '');
      const emptyAnth = await invokeBuiltInByokProvider({
        provider: 'anthropic', model: 'claude-3-5-haiku-latest', endpointUrl: `${base}/empty`,
        apiKey: 'k', systemPrompt: 's', prompt: 'p', maxTokens: 32,
      });
      assert.equal(emptyAnth.text, '');
      const emptyGem = await invokeBuiltInByokProvider({
        provider: 'gemini', model: 'gemini-2.5-flash', endpointUrl: `${base}/empty`,
        apiKey: 'k', systemPrompt: 's', prompt: 'p', maxTokens: 32,
      });
      assert.equal(emptyGem.text, '');
      const emptyOll = await invokeBuiltInByokProvider({
        provider: 'ollama', model: 'qwen2.5:14b-instruct', endpointUrl: `${base}/empty`,
        apiKey: '', systemPrompt: 's', prompt: 'p', maxTokens: 32,
      });
      assert.equal(emptyOll.text, '');

      await assert.rejects(() => invokeBuiltInByokProvider({
        provider: 'anthropic', model: 'm', endpointUrl: `${base}/empty`,
        apiKey: '', systemPrompt: 's', prompt: 'p', maxTokens: 32,
      }));
      await assert.rejects(() => invokeBuiltInByokProvider({
        provider: 'gemini', model: 'm', endpointUrl: `${base}/empty`,
        apiKey: '', systemPrompt: 's', prompt: 'p', maxTokens: 32,
      }));
      await assert.rejects(() => invokeBuiltInByokProvider({
        provider: 'ollama', model: 'm', endpointUrl: `${base}/nonobj`,
        apiKey: '', systemPrompt: 's', prompt: 'p', maxTokens: 32,
      }));
      await assert.rejects(() => invokeBuiltInByokProvider({
        provider: 'bogus' as ByokProviderId, model: 'm', endpointUrl: `${base}/empty`,
        apiKey: '', systemPrompt: 's', prompt: 'p', maxTokens: 32,
      }));
    } finally {
      server.close();
    }

    const workDir = makeTempDir('sov-byok-err-w-');
    const dataDir = makeTempDir('sov-byok-err-d-');
    const srv = await startSaUiServer({ dir: workDir, dataDir, port: 0 });
    const post = async (p: string, b: unknown) => {
      const r = await fetch(`${srv.url}${p}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Sovereign-CSRF': srv.csrfToken },
        body: JSON.stringify(b),
      });
      return r.status;
    };
    try {
      assert.equal(await post('/api/byok/config', { provider: 'bogus' }), 400);
      assert.equal(await post('/api/byok/rates', { provider: 'openai', model: 'gpt-4o', inputMicroCentsPer1M: -5 }), 400);
      assert.equal(await post('/api/byok/chat', { prompt: '' }), 400);
      assert.equal(await post('/api/printer/profiles', { name: '', documentType: 'payroll-check', offsetX: 0, offsetY: 0 }), 400);
      assert.equal(await post('/api/printer/profiles/delete', { id: 'missing-id' }), 404);
      const exp = await fetch(`${srv.url}/api/byok/export?format=json&engagementId=2026-q4`);
      assert.equal(exp.status, 200);
    } finally {
      await srv.close();
      rmSync(workDir, { recursive: true, force: true });
      rmSync(dataDir, { recursive: true, force: true });
    }
  });
});
