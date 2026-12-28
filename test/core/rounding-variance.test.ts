import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  DEFAULT_EXTERNAL_ROUNDING_TOLERANCE_CENTS,
  INTERNAL_TIEOUT_TOLERANCE_CENTS,
  evaluateRoundingVariance,
} from '../../src/core/rounding-variance.ts';

describe('two-tier rounding variance standard', () => {
  it('keeps internal ledger math at a strict zero-cent tie-out', () => {
    assert.equal(INTERNAL_TIEOUT_TOLERANCE_CENTS, 0n);
    const tied = evaluateRoundingVariance({ expectedCents: 1000n, actualCents: 1000n, tier: 'internal', label: 'TB' });
    assert.equal(tied.tag, 'TIED');
    assert.equal(tied.failsTieOut, false);
    const penny = evaluateRoundingVariance({ expectedCents: 1000n, actualCents: 1001n, tier: 'internal', label: 'TB' });
    assert.equal(penny.tag, 'CPA_EXCEPTION');
    assert.equal(penny.deltaCents, 1n);
    assert.equal(penny.failsTieOut, true);
  });

  it('logs external ROUNDING_VARIANCE within $1.00 and CPA_EXCEPTION above it', () => {
    assert.equal(DEFAULT_EXTERNAL_ROUNDING_TOLERANCE_CENTS, 100n);
    const within = evaluateRoundingVariance({
      expectedCents: 50_000n,
      actualCents: 50_075n,
      tier: 'external',
      label: '1099-NEC',
    });
    assert.equal(within.tag, 'ROUNDING_VARIANCE');
    assert.equal(within.failsTieOut, false);
    assert.match(within.auditNote, /ROUNDING_VARIANCE/);
    const over = evaluateRoundingVariance({
      expectedCents: 50_000n,
      actualCents: 50_101n,
      tier: 'external',
      label: 'K-1',
    });
    assert.equal(over.tag, 'CPA_EXCEPTION');
    assert.equal(over.deltaCents, 101n);
    assert.equal(over.failsTieOut, true);
    assert.match(over.auditNote, /CPA_EXCEPTION/);
  });

  it('honors a custom external tolerance and rejects a negative one', () => {
    const custom = evaluateRoundingVariance({
      expectedCents: 0n,
      actualCents: 250n,
      tier: 'external',
      toleranceCents: 250n,
      label: 'brokerage',
    });
    assert.equal(custom.tag, 'ROUNDING_VARIANCE');
    assert.throws(() => evaluateRoundingVariance({
      expectedCents: 0n,
      actualCents: 1n,
      tier: 'external',
      toleranceCents: -1n,
    }));
  });
});
