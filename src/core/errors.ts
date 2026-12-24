/**
 * One error type for everything the core refuses. Callers branch on `code`, not on message text,
 * so messages can stay written for people.
 */
export type ErrorCode =
  | 'INVALID_INPUT'
  | 'NOT_FOUND'
  | 'DUPLICATE'
  | 'UNBALANCED'
  | 'NOT_ALLOWED'
  | 'CONFLICT'
  | 'SCHEMA'
  | 'IO';

/** The one error type the core throws when it refuses something. Branch on code (an ErrorCode); message is written for people and may change between versions. */
export class SaError extends Error {
  readonly code: ErrorCode;
  constructor(code: ErrorCode, message: string) {
    super(message);
    this.name = 'SaError';
    this.code = code;
  }
}

/** Throws a typed SaError with the given ErrorCode and human-readable message. */
export function fail(code: ErrorCode, message: string): never {
  throw new SaError(code, message);
}
