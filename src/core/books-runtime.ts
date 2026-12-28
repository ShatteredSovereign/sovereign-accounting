/**
 * Facade for Books write helpers split out to keep books.ts within the
 * repository file-size and fan-out limits.
 */
export { postOnBooks, signOnBooks, type SignPostHost } from './books-sign-post.ts';
export { addSourceOnBooks, recordExtractionOnBooks, type SourceHost } from './books-sources.ts';
export { proposeWithPacket, type BooksCloseSurface } from './books-propose.ts';
export {
  exceptionsOf,
  finalizeClose,
  importAjes,
  planClose,
  proposeClose,
  redactCloseJson,
  type CloseExceptionReport,
  type PacketRedactScope,
  type YearEndClosePlan,
} from './books-close-api.ts';
export type { CloseGuardrailOptions } from './close-guardrails.ts';
export { readPacketByProposal, type TxnPacketRecord } from './txn-packet.ts';
export { verifyBooks, type VerifyOptions, type VerifyReport } from './verify.ts';
