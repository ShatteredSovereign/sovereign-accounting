/**
 * Assistant how-to answers from the isolated offline Help Wiki.
 * Built-in ledger lookups stay separate; this path only searches static guides.
 */
import { searchHelpWiki, type HelpWikiArticle } from '../help-wiki/index.ts';

const HOW_TO_LIMIT = 3;
const MAX_STEP_LINES = 8;

/** Structured Help Wiki answer for the Assistant drawer. */
export interface HelpWikiChatAnswer {
  readonly toolCalled: 'helpWiki.search';
  readonly reply: string;
  readonly helpHref: string;
}

/** True when the prompt is a how-to or help question. */
export function isHowToHelpPrompt(prompt: string): boolean {
  const lower = prompt.trim().toLowerCase();
  return lower.includes('how do i')
    || lower.includes('how to')
    || lower.startsWith('help ')
    || lower === 'help';
}

function normalizeHelpQuery(prompt: string): string {
  return prompt.replace(/\bback[\s-]?up\b/gi, 'backup');
}

function plainWikiLines(markdown: string): string {
  return markdown
    .split('\n')
    .map((line) => line.replace(/^#+\s*/, '').replace(/\*\*/g, '').replace(/`/g, '').trim())
    .filter((line) => line.length > 0)
    .slice(0, MAX_STEP_LINES)
    .join('\n');
}

function formatHelpReply(article: HelpWikiArticle): string {
  return `${article.title}\n\n${article.summary}\n\n${plainWikiLines(article.bodyMarkdown)}`;
}

/** Returns the top Help Wiki article for a how-to question, or null when none match. */
export function answerHelpWikiChat(prompt: string): HelpWikiChatAnswer | null {
  if (!isHowToHelpPrompt(prompt)) return null;
  const hits = searchHelpWiki(normalizeHelpQuery(prompt), HOW_TO_LIMIT).hits;
  const top = hits[0];
  if (top === undefined) return null;
  return {
    toolCalled: 'helpWiki.search',
    reply: formatHelpReply(top.article),
    helpHref: `/help-wiki?slug=${encodeURIComponent(top.article.slug)}`,
  };
}
