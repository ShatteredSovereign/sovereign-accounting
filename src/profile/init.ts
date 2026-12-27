/**
 * Builds a canonical sovereign.entity-profile.v1 document from books metadata and CLI flags.
 */
import { Books } from '../core/books.ts';
import { parseEntityProfile } from './validate.ts';
import type { EntityProfile, EntityProfileAddress } from './types.ts';
import { ENTITY_PROFILE_SCHEMA } from './types.ts';

/** Optional identity fields supplied when initializing a profile from existing books. */
export interface EntityProfileInitInput {
  readonly booksPath: string;
  readonly legalName?: string;
  readonly entityType?: string;
  readonly ein?: string;
  readonly fiscalYearEnd?: string;
  readonly address?: string;
  readonly accountingMethod?: string;
  readonly entityId?: string;
}

function addressOf(raw: string | undefined): EntityProfileAddress | string {
  if (raw === undefined || raw.trim() === '') return {};
  return raw.trim();
}

/** Creates a validated entity profile using the books name as the default legal name. */
export function initEntityProfileFromBooks(input: EntityProfileInitInput): EntityProfile {
  const books = Books.open(input.booksPath);
  try {
    const legalName = (input.legalName ?? books.name).trim();
    return parseEntityProfile({
      schemaVersion: ENTITY_PROFILE_SCHEMA,
      entityId: input.entityId,
      legalName,
      entityType: input.entityType ?? 'sole_prop',
      taxIds: input.ein === undefined ? {} : { ein: input.ein },
      accountingMethod: input.accountingMethod ?? 'accrual',
      fiscalYearEnd: input.fiscalYearEnd ?? '12-31',
      address: addressOf(input.address),
      updatedAt: new Date().toISOString(),
    });
  } finally {
    books.close();
  }
}
