/**
 * Assistant how-to answers from the isolated offline Help Wiki.
 * Built-in ledger lookups stay separate; this path only searches static guides.
 */
import { searchHelpWiki, type HelpWikiArticle } from '../help-wiki/index.ts';

const HOW_TO_LIMIT = 3;
const MAX_STEP_CHARS = 110;
const MAX_BULLET_STEPS = 3;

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

function stripWikiMarkup(line: string): string {
  return line.replace(/^#+\s*/, '').replace(/\*\*/g, '').replace(/`/g, '').replace(/^[-*]\s+/, '').trim();
}

function shortenStep(line: string): string {
  if (line.length <= MAX_STEP_CHARS) return line;
  return `${line.slice(0, MAX_STEP_CHARS - 3).trimEnd()}...`;
}

function wikiBulletSteps(markdown: string): readonly string[] {
  const rawLines = markdown.split('\n');
  const bullets = rawLines.filter((line) => /^\s*[-*]\s+/.test(line)).map(stripWikiMarkup).filter((line) => line.length > 0);
  const fallback = rawLines.map(stripWikiMarkup).filter((line) => line.length > 0).slice(1);
  const source = bullets.length > 0 ? bullets : fallback;
  return source.slice(0, MAX_BULLET_STEPS).map(shortenStep);
}

function firstTwoSentences(summary: string): string {
  const parts = summary.split(/(?<=\.)\s+/).map((part) => part.trim()).filter((part) => part.length > 0);
  return parts.slice(0, 2).join(' ');
}

function formatHelpReply(article: HelpWikiArticle): string {
  const bullets = wikiBulletSteps(article.bodyMarkdown).map((step) => `• ${step}`).join('\n');
  return `${article.title}\n\n${firstTwoSentences(article.summary)}\n\n${bullets}`;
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
