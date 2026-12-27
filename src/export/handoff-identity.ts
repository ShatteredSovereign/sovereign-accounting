/**
 * Map a discovered sovereign.entity-profile.v1 onto tax-handoff identity fields.
 * Tax-prep routes Form 1120-S / 1065 / 1120 from top-level entityType.
 */
import type { EntityProfile, EntityProfileAddress } from '../profile/types.ts';
import type { TaxSummaryEntity } from './types.ts';

/** Structured or free-text address copied onto a tax-handoff packet. */
export type TaxHandoffAddress = EntityProfileAddress | string;

/** Optional top-level identity fields embedded in sovereign.tax-handoff.v1. */
export interface TaxHandoffIdentityFields {
  readonly entityType: string;
  readonly legalName: string;
  readonly taxIds?: { readonly ein: string };
  readonly ein?: string;
  readonly address?: TaxHandoffAddress;
}

function profileEin(profile: EntityProfile): string | undefined {
  const ein = profile.taxIds.ein;
  return typeof ein === 'string' && ein.trim() !== '' ? ein.trim() : undefined;
}

function isBlankAddress(address: EntityProfile['address']): boolean {
  if (typeof address === 'string') return address.trim() === '';
  return Object.keys(address).length === 0;
}

function accountingMethodOf(profile: EntityProfile): 'cash' | 'accrual' {
  return profile.accountingMethod === 'cash' ? 'cash' : 'accrual';
}

/** Nested entity block used by existing tax-handoff consumers. */
export function taxHandoffEntityFromProfile(profile: EntityProfile, fallbackName: string): TaxSummaryEntity {
  const name = profile.legalName.trim() !== '' ? profile.legalName : fallbackName;
  return { name, entityType: profile.entityType, accountingMethod: accountingMethodOf(profile) };
}

/** Top-level identity copied from a validated entity profile. Omits blank EIN and address. */
export function taxHandoffIdentityFromProfile(profile: EntityProfile): TaxHandoffIdentityFields {
  const ein = profileEin(profile);
  return {
    entityType: profile.entityType,
    legalName: profile.legalName,
    ...(ein === undefined ? {} : { taxIds: { ein }, ein }),
    ...(isBlankAddress(profile.address) ? {} : { address: profile.address }),
  };
}
