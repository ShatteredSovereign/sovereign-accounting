/**
 * Sovereign Accounting SKU gating for a signature-verified SOV1 license.
 * Standalone accounting keys and Full Scale Bundle keys unlock this module.
 */
export const ACCOUNTING_SKU = 'sovereign-accounting';
export const SUITE_SKU = 'sovereign-suite';

const BUNDLE_SKUS: ReadonlySet<string> = new Set([
  SUITE_SKU,
  'sovereign-suite-standard',
  'sovereign-suite-complex',
  'sovereign-suite-practice',
  'sovereign-suite-firm',
  'accounting',
]);

function payloadOf(key: string): Record<string, unknown> | null {
  const payloadPart = key.trim().split('.')[1] ?? '';
  try {
    const parsed: unknown = JSON.parse(Buffer.from(payloadPart, 'base64url').toString('utf8'));
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return null;
    return parsed as Record<string, unknown>;
  } catch {
    // intentional-fallback: a verified key with unreadable JSON is treated as missing metadata.
    return null;
  }
}

/** Reads productSku from a signature-verified key, or null when absent. */
export function readVerifiedProductSku(key: string): string | null {
  const payload = payloadOf(key);
  if (payload === null) return null;
  const sku = payload['productSku'];
  return typeof sku === 'string' && sku.trim() !== '' ? sku.trim().toLowerCase() : null;
}

/** True when the SKU is Sovereign Accounting or a Full Scale Bundle. */
export function skuCoversAccounting(productSku: string): boolean {
  const sku = productSku.trim().toLowerCase();
  return sku === ACCOUNTING_SKU || BUNDLE_SKUS.has(sku);
}

/** True when a verified key's SKU entitles this module. */
export function licenseSkuEntitlesAccounting(key: string): boolean {
  const sku = readVerifiedProductSku(key);
  return sku !== null && skuCoversAccounting(sku);
}
