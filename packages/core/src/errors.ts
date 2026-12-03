/** Error codes from PRD 11. None of them moves money. */
export const ERROR_CODES = [
  "INVALID_INPUT",
  "STALE_INPUT",
  "ALREADY_PAID",
  "OVER_LIMIT",
  "ENS_UNRESOLVED",
  "TOKEN_NOT_ASSOCIATED",
  "QUOTE_REJECTED",
  "SWAP_FAILED",
  "PAY_FAILED",
  "DELEGATION_DENIED",
] as const;

export type ErrorCode = (typeof ERROR_CODES)[number];

export class VeyraError extends Error {
  readonly code: ErrorCode;
  readonly detail: Record<string, unknown>;
  constructor(code: ErrorCode, message: string, detail: Record<string, unknown> = {}) {
    super(message);
    this.name = "VeyraError";
    this.code = code;
    this.detail = detail;
  }
}

export const isVeyraError = (e: unknown): e is VeyraError => e instanceof VeyraError;
