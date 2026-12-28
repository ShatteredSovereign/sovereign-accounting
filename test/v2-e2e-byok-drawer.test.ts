import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { Script } from 'node:vm';
import { BYOK_HELP_TEXT, answerByokHelp } from '../src/suite/byok-help.ts';
import { runDeterministicToolChat } from '../src/suite/ai-settings.ts';
import { buildClientAppJs } from '../src/ui/client-app.ts';
import { startSaUiServer } from '../src/ui/server.ts';
import { tempDir } from './helpers.ts';

const FAKE_KEY = 'test-local-ai-key-not-real';

async function acceptTerms(url: string, csrf: string): Promise<void> {
  await fetch(`${url}/api/terms/accept`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Sovereign-CSRF': csrf },
    body: JSON.stringify({ accepted: true, acceptedBy: 'Owner' }),
  });
}

describe('assistant drawer optional AI key setup', () => {
  it('explains BYOK in plain English from chat and the drawer', () => {
    assert.equal(answerByokHelp('what is BYOK?'), BYOK_HELP_TEXT);
    assert.equal(answerByokHelp('how do I add an AI key?'), BYOK_HELP_TEXT);
    assert.match(BYOK_HELP_TEXT, /You don't need a key to use Sovereign/);
    assert.match(BYOK_HELP_TEXT, /platform\.openai\.com\/api-keys/);
    assert.match(BYOK_HELP_TEXT, /console\.anthropic\.com\/settings\/keys/);
    assert.match(BYOK_HELP_TEXT, /console\.x\.ai/);
    assert.match(BYOK_HELP_TEXT, /aistudio\.google\.com\/apikey/);
    assert.doesNotMatch(BYOK_HELP_TEXT, /harness|router/i);
    const chat = runDeterministicToolChat('what is BYOK?', { dataDir: tempDir(), activeBooksPath: null });
    assert.equal(chat.toolCalled, 'assistant.byokHelp');
    assert.equal(chat.reply, BYOK_HELP_TEXT);
    const js = buildClientAppJs();
    assert.doesNotThrow(() => new Script(js));
    assert.match(js, /save-ai-key/);
    assert.match(js, /remove-ai-key/);
    assert.match(js, /sov-drawer-byok-key/);
  });

  it('renders the offline badge, collapsible key form, and never echoes a saved key', async () => {
    const workDir = tempDir();
    const dataDir = tempDir();
    const srv = await startSaUiServer({ dir: workDir, dataDir, port: 0 });
    try {
      await acceptTerms(srv.url, srv.csrfToken);
      const home = await (await fetch(`${srv.url}/`)).text();
      assert.match(home, /Offline Assistant Ready · No AI key needed/);
      assert.match(home, /Optional: Connect Your Own AI Key/);
      assert.match(home, /data-testid="drawer-byok-key"/);
      assert.match(home, /type="password"/);
      assert.match(home, /data-testid="btn-save-ai-key"/);
      assert.match(home, /platform\.openai\.com\/api-keys/);
      const asked = await fetch(`${srv.url}/api/ai/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Sovereign-CSRF': srv.csrfToken },
        body: JSON.stringify({ prompt: 'how do I add an AI key?' }),
      });
      const askedJson = await asked.json() as { reply: string };
      assert.equal(askedJson.reply, BYOK_HELP_TEXT);
      const saved = await fetch(`${srv.url}/api/byok/config`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Sovereign-CSRF': srv.csrfToken },
        body: JSON.stringify({ provider: 'openai', apiKey: FAKE_KEY, irc7216Acknowledged: true }),
      });
      assert.equal(saved.status, 200);
      const savedText = await saved.text();
      assert.doesNotMatch(savedText, new RegExp(FAKE_KEY));
      const after = await (await fetch(`${srv.url}/`)).text();
      assert.match(after, /AI key saved on this computer/);
      assert.match(after, /data-testid="btn-remove-ai-key"/);
      assert.doesNotMatch(after, new RegExp(FAKE_KEY));
      const state = await (await fetch(`${srv.url}/api/byok/state`)).text();
      assert.doesNotMatch(state, new RegExp(FAKE_KEY));
      const cleared = await fetch(`${srv.url}/api/byok/clear-key`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Sovereign-CSRF': srv.csrfToken },
        body: JSON.stringify({}),
      });
      assert.equal(cleared.status, 200);
      const reset = await (await fetch(`${srv.url}/`)).text();
      assert.match(reset, /Offline Assistant Ready · No AI key needed/);
      assert.doesNotMatch(reset, /data-testid="btn-remove-ai-key"/);
    } finally {
      await srv.close();
    }
  });
});
