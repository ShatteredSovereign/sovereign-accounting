/**
 * Parses CLI address flags into the canonical structured address object used by
 * sovereign.entity-profile.v1 and downstream e-file modules.
 */
import type { EntityProfileAddress } from './types.ts';

const CITY_STATE_ZIP = /^([A-Za-z]{2})\s+(\d{5}(?:-\d{4})?)$/;

/** Structured or free-text address inputs accepted by `sa entity-profile init`. */
export interface AddressInitInput {
  readonly address?: string;
  readonly street?: string;
  readonly city?: string;
  readonly state?: string;
  readonly zip?: string;
}

function trim(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  const next = value.trim();
  return next === '' ? undefined : next;
}

function putAddressField(target: EntityProfileAddress, key: 'line1' | 'city' | 'state' | 'postalCode', value: string | undefined): void {
  if (value !== undefined) target[key] = value;
}

function fromParts(input: AddressInitInput): EntityProfileAddress | undefined {
  const line1 = trim(input.street);
  const city = trim(input.city);
  const state = trim(input.state);
  const postalCode = trim(input.zip);
  if ([line1, city, state, postalCode].every((part) => part === undefined)) return undefined;
  const address: EntityProfileAddress = { country: 'US' };
  putAddressField(address, 'line1', line1);
  putAddressField(address, 'city', city);
  putAddressField(address, 'state', state === undefined ? undefined : state.toUpperCase());
  putAddressField(address, 'postalCode', postalCode);
  return address;
}

function parseCommaAddress(raw: string): EntityProfileAddress {
  const parts = raw.split(',').map((p) => p.trim()).filter((p) => p !== '');
  if (parts.length >= 3) {
    const last = parts[parts.length - 1] ?? '';
    const match = CITY_STATE_ZIP.exec(last);
    const city = parts[parts.length - 2];
    const line1 = parts[0];
    const state = match?.[1];
    const postalCode = match?.[2];
    if (state !== undefined && postalCode !== undefined && city !== undefined && line1 !== undefined) {
      return { line1, city, state: state.toUpperCase(), postalCode, country: 'US' };
    }
  }
  return { line1: raw.trim(), country: 'US' };
}

/** Builds a structured address from `--address` and/or `--street`/`--city`/`--state`/`--zip`. */
export function parseInitAddress(input: AddressInitInput): EntityProfileAddress {
  const parts = fromParts(input);
  if (parts !== undefined) return parts;
  const raw = trim(input.address);
  if (raw === undefined) return {};
  return parseCommaAddress(raw);
}
