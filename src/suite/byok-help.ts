/**
 * Plain-English Bring Your Own Key help for the Assistant drawer and chat.
 * Built-in ledger questions stay offline; a key is optional.
 */

/** Exact plain-English explanation shown in the drawer and returned by chat. */
export const BYOK_HELP_TEXT = [
  "You don't need a key to use Sovereign. Built-in questions (cash balance, net income, what needs review, trial balance) work 100% offline right now.",
  'What "Bring Your Own Key" means: If you want deeper natural-language help, you can connect your own account from OpenAI (ChatGPT), Anthropic (Claude), xAI (Grok), or Google (Gemini). You pay that provider directly, and your key stays only on your computer.',
  'How to get a key:',
  'OpenAI: sign in at platform.openai.com/api-keys -> click Create new secret key -> copy and paste below.',
  'Anthropic: sign in at console.anthropic.com/settings/keys -> click Create Key -> copy and paste below.',
  'xAI (Grok): sign in at console.x.ai -> open API Keys -> click Create API key -> copy and paste below.',
  'Google Gemini: sign in at aistudio.google.com/apikey -> click Create API key -> copy and paste below.',
].join('\n\n');

/** True when the prompt asks how to add a key or what Bring Your Own Key means. */
export function isByokHelpPrompt(prompt: string): boolean {
  const lower = prompt.trim().toLowerCase();
  return lower.includes('byok')
    || lower.includes('bring your own')
    || lower.includes('ai key')
    || lower.includes('api key');
}

/** Returns the shared plain-English BYOK explanation when the prompt asks for it. */
export function answerByokHelp(prompt: string): string | null {
  return isByokHelpPrompt(prompt) ? BYOK_HELP_TEXT : null;
}
