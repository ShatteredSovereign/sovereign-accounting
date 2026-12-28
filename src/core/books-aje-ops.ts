/**
 * Import CPA-approved sovereign.accounting.aje.v1 payloads as tagged proposals.
 */
import { parseAjeV1Payload, type AjeV1Payload } from './aje-v1.ts';
import type { CloseHost } from './books-close.ts';
import type { EntryDraft, Proposal } from './books-types.ts';

function ajeDraft(aje: AjeV1Payload['ajes'][number], payload: AjeV1Payload, fallbackSource: string): EntryDraft {
  const cites = aje.cites.length > 0 ? aje.cites : [{ source: fallbackSource }];
  return {
    date: aje.date,
    memo: aje.memo,
    kind: 'adjusting',
    lines: aje.lines.map((l) => ({
      account: l.account,
      amountCents: BigInt(l.amountCents),
      ...(l.memo === undefined ? {} : { memo: l.memo }),
    })),
    cites,
    confirmBackdate: true,
    missingSupport: cites.length === 0,
    audit: {
      originModule: 'sovereign-workpapers',
      ...(payload.clientId === null ? {} : { clientId: payload.clientId }),
      ...(payload.engagementId === null ? {} : { engagementId: payload.engagementId }),
      linkedRecordIds: [`aje:${aje.id}`],
    },
  };
}

/** Import CPA-approved AJE v1 payloads as tagged proposals (packets). */
export function importAjeV1(host: CloseHost, raw: unknown, by: string, fallbackSource: string): Proposal[] {
  const payload: AjeV1Payload = parseAjeV1Payload(raw);
  return payload.ajes.map((aje) => host.propose(ajeDraft(aje, payload, fallbackSource), by));
}
