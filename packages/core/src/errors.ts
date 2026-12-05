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
  "SLIPPAGE_EXCEEDED",
  // Our side failed, not the agent turning something down: an endpoint down or answering an error, a wallet short of funds.
  "UPSTREAM_FAILED",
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

// Failures of our own plumbing. They go in the trail as "failed", not in the list of things the agent refused.
const OPERATIONAL: ReadonlySet<ErrorCode> = new Set<ErrorCode>(["UPSTREAM_FAILED", "PAY_FAILED", "SWAP_FAILED"]);
export const isOperational = (code: ErrorCode) => OPERATIONAL.has(code);

export const isVeyraError = (e: unknown): e is VeyraError => e instanceof VeyraError;
