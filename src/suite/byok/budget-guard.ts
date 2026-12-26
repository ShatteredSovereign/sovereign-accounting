/**
 * Fail-closed spend-cap guardrail (BudgetGuard) preventing BYOK bill shock across
 * session and UTC-day windows. Uses integer micro-cent accounting (FM-023, FM-029).
 */
import {
  BYOK_COST_DISCLOSURE,
  MICRO_CENTS_PER_CENT,
  assertFiniteNonNeg,
  microCentsToCents,
} from './rate-table.ts';

/** Default session spend cap ($5.00 = 500 US cents). */
export const DEFAULT_SESSION_CAP_CENTS = 500;

/** Default UTC-day spend cap ($20.00 = 2000 US cents). */
export const DEFAULT_DAILY_CAP_CENTS = 2000;
const UTC_DAY_LEN = 10;
const CENTS_DISPLAY_SCALE = 10_000;

/** Configuration for BudgetGuard. */
export interface BudgetGuardConfig {
  readonly sessionCapCents?: number;
  readonly dailyCapCents?: number;
  readonly now?: () => number;
}

/** Snapshot of current session and daily spend against configured caps. */
export interface BudgetSnapshot {
  readonly sessionSpentMicroCents: number;
  readonly sessionSpentCents: number;
  readonly sessionCapCents: number;
  readonly sessionRemainingCents: number;
  readonly dailySpentMicroCents: number;
  readonly dailySpentCents: number;
  readonly dailyCapCents: number;
  readonly dailyRemainingCents: number;
  readonly utcDay: string;
  readonly disclosure: string;
}

/** Error thrown when an estimated or actual BYOK request exceeds session or daily spend caps. */
export class BudgetExceededError extends Error {
  readonly code = 'BUDGET_EXCEEDED' as const;
  readonly window: 'session' | 'daily';
  readonly capCents: number;
  readonly spentCents: number;
  readonly attemptedCents: number;

  constructor(params: {
    readonly window: 'session' | 'daily';
    readonly capCents: number;
    readonly spentCents: number;
    readonly attemptedCents: number;
  }) {
    super(
      `BYOK ${params.window} spend cap exceeded: spent ${params.spentCents}¢ + attempted ${params.attemptedCents}¢ > cap ${params.capCents}¢.`,
    );
    this.name = 'BudgetExceededError';
    this.window = params.window;
    this.capCents = params.capCents;
    this.spentCents = params.spentCents;
    this.attemptedCents = params.attemptedCents;
  }
}

function utcDayFromMs(ms: number): string {
  return new Date(ms).toISOString().slice(0, UTC_DAY_LEN);
}

/** Fail-closed spend-cap guardrail for BYOK sessions. */
export class BudgetGuard {
  private sessionCapCents: number;
  private dailyCapCents: number;
  private sessionSpentMicroCents = 0;
  private dailySpentMicroCents = 0;
  private currentUtcDay: string;
  private readonly now: () => number;

  constructor(config: BudgetGuardConfig = {}) {
    this.now = config.now ?? (() => Date.now());
    this.sessionCapCents = assertFiniteNonNeg(
      config.sessionCapCents ?? DEFAULT_SESSION_CAP_CENTS,
      'sessionCapCents',
    );
    this.dailyCapCents = assertFiniteNonNeg(
      config.dailyCapCents ?? DEFAULT_DAILY_CAP_CENTS,
      'dailyCapCents',
    );
    this.currentUtcDay = utcDayFromMs(this.now());
  }

  private rollDayIfNeeded(): void {
    const today = utcDayFromMs(this.now());
    if (today !== this.currentUtcDay) {
      this.currentUtcDay = today;
      this.dailySpentMicroCents = 0;
    }
  }

  /** Updates session and daily caps (validates finite non-negative numbers, FM-029). */
  updateCaps(sessionCapCents: number, dailyCapCents: number): void {
    this.sessionCapCents = assertFiniteNonNeg(sessionCapCents, 'sessionCapCents');
    this.dailyCapCents = assertFiniteNonNeg(dailyCapCents, 'dailyCapCents');
  }

  /** Fails closed if adding estimatedMicroCents would exceed either session or daily cap. */
  assertWithinBudget(estimatedMicroCents: number): void {
    this.rollDayIfNeeded();
    const est = Math.round(assertFiniteNonNeg(estimatedMicroCents, 'estimatedMicroCents'));
    const sessionCapMicro = Math.round(this.sessionCapCents * MICRO_CENTS_PER_CENT);
    const dailyCapMicro = Math.round(this.dailyCapCents * MICRO_CENTS_PER_CENT);
    if (this.sessionSpentMicroCents + est > sessionCapMicro) {
      throw new BudgetExceededError({
        window: 'session',
        capCents: this.sessionCapCents,
        spentCents: microCentsToCents(this.sessionSpentMicroCents),
        attemptedCents: microCentsToCents(est),
      });
    }
    if (this.dailySpentMicroCents + est > dailyCapMicro) {
      throw new BudgetExceededError({
        window: 'daily',
        capCents: this.dailyCapCents,
        spentCents: microCentsToCents(this.dailySpentMicroCents),
        attemptedCents: microCentsToCents(est),
      });
    }
  }

  /** Records actual micro-cent spend after a completed provider call. */
  recordSpend(actualMicroCents: number): BudgetSnapshot {
    this.rollDayIfNeeded();
    const micro = Math.round(assertFiniteNonNeg(actualMicroCents, 'actualMicroCents'));
    this.sessionSpentMicroCents += micro;
    this.dailySpentMicroCents += micro;
    return this.getSnapshot();
  }

  /** Returns a read-only snapshot of session and daily budget utilization. */
  getSnapshot(): BudgetSnapshot {
    this.rollDayIfNeeded();
    const sessionSpentCents = microCentsToCents(this.sessionSpentMicroCents);
    const dailySpentCents = microCentsToCents(this.dailySpentMicroCents);
    return {
      sessionSpentMicroCents: this.sessionSpentMicroCents,
      sessionSpentCents,
      sessionCapCents: this.sessionCapCents,
      sessionRemainingCents: Math.max(0, Math.round((this.sessionCapCents - sessionSpentCents) * CENTS_DISPLAY_SCALE) / CENTS_DISPLAY_SCALE),
      dailySpentMicroCents: this.dailySpentMicroCents,
      dailySpentCents,
      dailyCapCents: this.dailyCapCents,
      dailyRemainingCents: Math.max(0, Math.round((this.dailyCapCents - dailySpentCents) * CENTS_DISPLAY_SCALE) / CENTS_DISPLAY_SCALE),
      utcDay: this.currentUtcDay,
      disclosure: BYOK_COST_DISCLOSURE,
    };
  }
}
