/**
 * Self-contained Markdown and XSS-safe offline HTML renderers for ClientOrganizerPacket.
 */
import { escapeHtml } from '../viewer/html.ts';
import type { ClientOrganizerPacket } from './organizer.ts';

/** Renders a portable Markdown Annual Client Organizer packet. */
export function renderOrganizerMarkdown(packet: ClientOrganizerPacket): string {
  const lines: string[] = [
    `# ${String(packet.taxYear)} Annual Client Organizer — ${packet.clientName}`,
    '',
    `- **Tier:** ${packet.tier}`,
    `- **Prior Year Reference:** ${String(packet.priorYear)} (${String(packet.priorAccountCount)} accounts)`,
    `- **Proforma SHA-256:** \`${packet.proformaSha256}\``,
    '',
    '## 1. Expected Documents (Confirm & Check Off)',
    '',
    '| ID | Form | Payer / Item | Prior Reference | Status |',
    '|---|---|---|---|---|',
  ];
  for (const d of packet.documents) {
    lines.push(`| ${d.id} | ${d.formType} | ${d.payerName} | ${d.priorReference} | ${d.status} |`);
  }
  lines.push('', '## 2. Annual Confirmation Questions', '');
  for (const q of packet.questions) {
    lines.push(`- **[${q.id}] (${q.section})** ${q.prompt}`);
    lines.push(`  - Prior context: ${q.priorContext}`);
    lines.push(`  - Answer: ${q.answer ?? 'pending'}`);
  }
  lines.push('');
  return lines.join('\n');
}

/** Renders a clean, self-contained, strictly XSS-escaped offline HTML Client Organizer. */
export function renderOrganizerHtml(packet: ClientOrganizerPacket): string {
  const docRows = packet.documents
    .map(
      (d) =>
        `<tr><td>${escapeHtml(d.id)}</td><td>${escapeHtml(d.formType)}</td><td>${escapeHtml(d.payerName)}</td><td>${escapeHtml(d.priorReference)}</td><td>${escapeHtml(d.status)}</td></tr>`,
    )
    .join('');
  const qItems = packet.questions
    .map(
      (q) =>
        `<li><strong>[${escapeHtml(q.id)}]</strong> ${escapeHtml(q.prompt)}<br/><small>${escapeHtml(q.priorContext)} — Answer: ${escapeHtml(q.answer ?? 'pending')}</small></li>`,
    )
    .join('');
  return [
    '<!doctype html>',
    '<html lang="en"><head><meta charset="utf-8"/>',
    `<title>${escapeHtml(String(packet.taxYear))} Client Organizer — ${escapeHtml(packet.clientName)}</title>`,
    '<style>body{font-family:system-ui,sans-serif;max-width:900px;margin:2rem auto;padding:0 1rem;color:#111}table{width:100%;border-collapse:collapse;margin:1rem 0}th,td{border:1px solid #ccc;padding:.4rem .6rem;text-align:left}th{background:#f5f5f5}</style>',
    '</head><body>',
    `<h1>${escapeHtml(String(packet.taxYear))} Annual Client Organizer — ${escapeHtml(packet.clientName)}</h1>`,
    `<p>Prior year: ${escapeHtml(String(packet.priorYear))} | Tier: ${escapeHtml(packet.tier)} | Proforma SHA-256: <code>${escapeHtml(packet.proformaSha256)}</code></p>`,
    '<h2>1. Expected Documents</h2>',
    `<table><thead><tr><th>ID</th><th>Form</th><th>Payer / Item</th><th>Prior Reference</th><th>Status</th></tr></thead><tbody>${docRows}</tbody></table>`,
    '<h2>2. Annual Confirmation Questions</h2>',
    `<ul>${qItems}</ul>`,
    '</body></html>',
  ].join('\n');
}
