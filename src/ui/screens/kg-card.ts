/**
 * CSP-safe Knowledge Graph explorer, chain-integrity badge, and firm-promotion review queue
 * card rendered on the Firm Binder screen inside `sa ui`.
 */
import { join } from 'node:path';
import type { Books } from '../../core/index.ts';
import { FirmKnowledgeStore, ClientKnowledgeGraph } from '../../kg/index.ts';
import { escapeHtml, renderCard } from '../design-system/index.ts';
import type { UiWorkspaceSession } from '../workspace-state.ts';

function renderPendingQueue(session: UiWorkspaceSession): string {
  const firm = FirmKnowledgeStore.open(join(session.rootDir, 'kg-firm.sqlite'));
  try {
    const pending = firm.listProposals('pending');
    if (pending.length === 0) {
      return '<p class="sov-metric-sub" data-testid="kg-promote-queue">No pending firm-layer promotions.</p>';
    }
    const items = pending
      .map(
        (p) =>
          `<div class="sov-row sov-mt-sm"><span><strong>${escapeHtml(p.title)}</strong> (${escapeHtml(p.proposalId)})</span>` +
          `<button type="button" class="sov-btn sov-btn-primary" data-testid="btn-kg-approve" data-action="kg-approve" data-proposal-id="${escapeHtml(p.proposalId)}">Approve</button>` +
          `<button type="button" class="sov-btn" data-testid="btn-kg-reject" data-action="kg-reject" data-proposal-id="${escapeHtml(p.proposalId)}">Reject</button></div>`,
      )
      .join('');
    return `<div data-testid="kg-promote-queue">${items}</div>`;
  } finally {
    firm.close();
  }
}

/** Renders the Per-Client Knowledge Graph card (search, 2-hop explorer, verify badge, firm promotion). */
export function renderKnowledgeGraphCard(session: UiWorkspaceSession, books: Books): string {
  const kg = ClientKnowledgeGraph.open(books.path);
  let badgeHtml: string;
  try {
    kg.syncFromBooks(books);
    const v = kg.verify();
    const tone = v.ok ? 'sov-badge-ok' : 'sov-badge-danger';
    const label = v.ok
      ? `Chain Verified · ${v.count} entries · ${v.headHash.slice(0, 10)}`
      : `Chain Tampered (${v.errors.length} issue(s))`;
    badgeHtml = `<span class="sov-badge ${tone}" data-testid="kg-chain-badge">${escapeHtml(label)}</span>`;
  } finally {
    kg.close();
  }

  return renderCard({
    title: 'Per-Client Knowledge Graph (ADR 0016)',
    actionsHtml: badgeHtml,
    bodyHtml: [
      '<p class="sov-metric-sub">Hash-chained per-client workpaper graph with rebuildable FTS5 search, 2-hop traversal, and human-reviewed firm-layer promotion.</p>',
      '<div class="sov-row">',
      '<input id="sov-kg-search-input" data-testid="kg-search-input" class="sov-input" type="search" placeholder="Search KG nodes (ref, title, memo)..." />',
      '<button type="button" class="sov-btn sov-btn-primary" data-testid="btn-kg-search" data-action="kg-search">Search KG</button>',
      '<button type="button" class="sov-btn" data-testid="btn-kg-verify" data-action="kg-verify">Verify Chain</button>',
      '</div>',
      '<div id="sov-kg-search-results" data-testid="kg-search-results" class="sov-metric-sub sov-mt-sm" role="status"></div>',
      '<div class="sov-row sov-mt-sm">',
      '<input id="sov-kg-neighbors-input" data-testid="kg-neighbors-input" class="sov-input" type="text" placeholder="Node ID for 2-hop explorer (e.g. je:1)" />',
      '<button type="button" class="sov-btn" data-testid="btn-kg-neighbors" data-action="kg-neighbors">Explore 2-Hop</button>',
      '</div>',
      '<div id="sov-kg-neighbors-results" data-testid="kg-neighbors-results" class="sov-metric-sub sov-mt-sm" role="status"></div>',
      '<div class="sov-row sov-mt-sm">',
      '<input id="sov-kg-promote-node" data-testid="kg-promote-node-id" class="sov-input" type="text" placeholder="Node ID to propose for kg-firm" />',
      '<input id="sov-kg-promote-rationale" data-testid="kg-promote-rationale" class="sov-input" type="text" placeholder="De-identified firm rationale" />',
      '<button type="button" class="sov-btn" data-testid="btn-kg-promote" data-action="kg-promote">Propose Promotion</button>',
      '</div>',
      '<div id="sov-kg-promote-status" data-testid="kg-promote-status" class="sov-metric-sub sov-mt-sm" role="status"></div>',
      renderPendingQueue(session),
    ].join(''),
  });
}
