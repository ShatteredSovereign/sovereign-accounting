/**
 * Builds a canonical sovereign.entity-profile.v1 document from books metadata and CLI flags.
 */
import { Books } from '../core/books.ts';
import { parseInitAddress, type AddressInitInput } from './address.ts';
import { parseEntityProfile } from './validate.ts';
import type { EntityProfile } from './types.ts';
import { ENTITY_PROFILE_SCHEMA } from './types.ts';

/** Optional identity fields supplied when initializing a profile from existing books. */
export interface EntityProfileInitInput extends AddressInitInput {
  readonly booksPath: string;
  readonly legalName?: string;
  readonly entityType?: string;
  readonly ein?: string;
  readonly fiscalYearEnd?: string;
  readonly accountingMethod?: string;
  readonly entityId?: string;
  readonly phone?: string;
  readonly email?: string;
}

function inferEntityType(books: Books): string {
  if (books.entityType !== null) return books.entityType;
  const names = books.accounts().map((a) => a.name.toLowerCase());
  if (names.some((n) => n.includes('s-corp') || n.includes('retained earnings (aaa)') || n.includes('shareholder distribution'))) {
    return 's_corp';
  }
  if (names.some((n) => n.includes('partners capital'))) return 'partnership';
  if (names.some((n) => n.includes('personal net worth'))) return 'individual';
  if (names.some((n) => n === 'common stock')) return 'c_corp';
  return 'sole_prop';
}

function contactsOf(input: EntityProfileInitInput): unknown {
  const phone = input.phone?.trim() ?? '';
  const email = input.email?.trim() ?? '';
  if (phone === '' && email === '') return undefined;
  return [{ ...(phone === '' ? {} : { phone }), ...(email === '' ? {} : { email }) }];
}

/** Creates a validated entity profile using the books name as the default legal name. */
export function initEntityProfileFromBooks(input: EntityProfileInitInput): EntityProfile {
  const books = Books.open(input.booksPath);
  try {
    const legalName = (input.legalName ?? books.name).trim();
    const contacts = contactsOf(input);
    return parseEntityProfile({
      schemaVersion: ENTITY_PROFILE_SCHEMA,
      entityId: input.entityId,
      legalName,
      entityType: input.entityType ?? inferEntityType(books),
      taxIds: input.ein === undefined ? {} : { ein: input.ein },
      accountingMethod: input.accountingMethod ?? 'accrual',
      fiscalYearEnd: input.fiscalYearEnd ?? '12-31',
      address: parseInitAddress(input),
      ...(contacts === undefined ? {} : { contacts }),
      updatedAt: new Date().toISOString(),
    });
  } finally {
    books.close();
  }
}
