import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { Script } from 'node:vm';
import { BYOK_HELP_TEXT } from '../src/suite/byok-help.ts';
import { runDeterministicToolChat } from '../src/suite/ai-settings.ts';
import { answerHelpWikiChat, isHowToHelpPrompt } from '../src/suite/help-chat.ts';
import { buildClientAppJs } from '../src/ui/client-app.ts';
import { startSaUiServer } from '../src/ui/server.ts';
import { tempDir } from './helpers.ts';

function assertBackupWikiReply(): void {
  const backup = answerHelpWikiChat('how do I back up?');
  assert.equal(backup?.toolCalled, 'helpWiki.search');
  assert.match(backup?.reply ?? '', /Nightly Firm Backups/);
  assert.match(backup?.reply ?? '', /plain user-chosen folder|VACUUM INTO|Atomic Snapshots/);
  assert.match(backup?.reply ?? '', /• /);
  assert.ok((backup?.reply ?? '').split('\n').length <= 8);
  assert.equal(backup?.helpHref, '/help-wiki?slug=nightly-backups-hardware-recovery');
}

function assertOtherHowToReplies(): void {
  const restore = runDeterministicToolChat('how do I restore a deleted workpaper?', {
    dataDir: tempDir(),
    activeBooksPath: null,
  });
  assert.equal(restore.toolCalled, 'helpWiki.search');
  assert.match(restore.reply, /Restoring a Single Deleted or Ruined Workpaper/);
  assert.equal(restore.helpHref, '/help-wiki?slug=workpaper-revision-history-owner-trash');
  const closePeriod = answerHelpWikiChat('how do I close a period?');
  assert.ok((closePeriod?.reply ?? '').length > 0);
  assert.match(closePeriod?.helpHref ?? '', /^\/help-wiki\?slug=/);
  const bank = answerHelpWikiChat('how do I import bank statements?');
  assert.ok((bank?.reply ?? '').length > 0);
  const byok = runDeterministicToolChat('how do I add an AI key?', { dataDir: tempDir(), activeBooksPath: null });
  assert.equal(byok.reply, BYOK_HELP_TEXT);
  assert.equal(byok.helpHref, undefined);
}

describe('assistant how-to questions use the offline help wiki', () => {
  it('returns the top wiki article, steps, and a /help-wiki link', () => {
    assert.equal(isHowToHelpPrompt('What is my cash balance?'), false);
    assert.equal(answerHelpWikiChat('What is my cash balance?'), null);
    assert.equal(isHowToHelpPrompt('how to print checks'), true);
    assert.equal(isHowToHelpPrompt('help'), true);
    assert.equal(answerHelpWikiChat('help zz'), null);
    assertBackupWikiReply();
    assertOtherHowToReplies();
  });

  it('shows the quick-lookup drawer header and serves /help-wiki article links', async () => {
    const js = buildClientAppJs();
    assert.doesNotThrow(() => new Script(js));
    assert.match(js, /ai-chat-help-link/);
    assert.match(js, /Open full article/);
    assert.match(js, /openHelpArticle/);
    const workDir = tempDir();
    const dataDir = tempDir();
    const srv = await startSaUiServer({ dir: workDir, dataDir, port: 0 });
    try {
      await fetch(`${srv.url}/api/terms/accept`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Sovereign-CSRF': srv.csrfToken },
        body: JSON.stringify({ accepted: true, acceptedBy: 'Owner' }),
      });
      const home = await (await fetch(`${srv.url}/`)).text();
      assert.match(home, /Built-in Quick Lookups · Optional AI Key \(BYOK\)/);
      assert.doesNotMatch(home, /Offline AI|Local AI/);
      const wiki = await fetch(`${srv.url}/help-wiki?slug=nightly-backups-hardware-recovery`);
      assert.equal(wiki.status, 200);
      assert.match(await wiki.text(), /help-wiki-screen/);
      const asked = await fetch(`${srv.url}/api/ai/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Sovereign-CSRF': srv.csrfToken },
        body: JSON.stringify({ prompt: 'how do I back up?' }),
      });
      const body = await asked.json() as { reply: string; helpHref?: string; toolCalled: string };
      assert.equal(body.toolCalled, 'helpWiki.search');
      assert.equal(body.helpHref, '/help-wiki?slug=nightly-backups-hardware-recovery');
      assert.match(body.reply, /Nightly Firm Backups/);
    } finally {
      await srv.close();
    }
  });
});
