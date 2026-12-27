/**
 * Minimal SimpleFIN BYO-Token setup/sync panel. Never renders a stored Access URL.
 */
import { escapeHtml, renderCard } from '../design-system/index.ts';
import { hasSimpleFinAccessUrl, simpleFinClaimedAt } from '../../intake/simplefin/store.ts';

/** Renders the SimpleFIN claim/sync card for the Transactions screen. */
export function renderSimpleFinCard(booksPath: string | null): string {
  const claimed = booksPath !== null && hasSimpleFinAccessUrl(booksPath);
  const claimedAt = booksPath === null ? null : simpleFinClaimedAt(booksPath);
  const status = claimed
    ? `Claimed at ${escapeHtml(claimedAt ?? 'unknown')}. Access URL is stored encrypted and is not shown.`
    : 'Paste a SimpleFIN Setup Token. Sync stays on this computer; nothing is sent to Infinite Systems.';
  const body = [
    `<p class="sov-metric-sub" data-testid="simplefin-claimed">${status}</p>`,
    '<label>Setup Token <input id="sov-simplefin-token" data-testid="simplefin-token-input" type="password" class="sov-input" autocomplete="off"/></label>',
    '<div class="sov-row">',
    '<button type="button" class="sov-btn sov-btn-primary" data-testid="btn-simplefin-claim" data-action="simplefin-claim">Claim SimpleFIN Token</button>',
    '<button type="button" class="sov-btn" data-testid="btn-simplefin-sync" data-action="simplefin-sync">Sync Bank Feed</button>',
    '</div>',
    '<div id="sov-simplefin-status" data-testid="simplefin-status" class="sov-metric-sub" role="status"></div>',
  ].join('');
  return renderCard({ title: 'SimpleFIN Bridge (BYO Token)', bodyHtml: body });
}
