import { VeyraError } from "./errors";
import { computeShare } from "./share";
import type { VerifiedResult } from "./schema";

export type Limits = {
  perPayoutMinor: bigint;
  perDayMinor: bigint;
  maxSlippageBps: number;
  replayWindowSec: number;
  reviewWindowSec: number;
  perReadMinor: bigint;
  readsPerDayMinor: bigint;
};

export const DEFAULT_LIMITS: Limits = {
  perPayoutMinor: 250_000_000n,
  perDayMinor: 2_000_000_000n,
  maxSlippageBps: 50,
  replayWindowSec: 15 * 60,
  reviewWindowSec: 10 * 60,
  perReadMinor: 10_000n,
  readsPerDayMinor: 10_000_000n,
};

export type PaymentCheck = {
  result: VerifiedResult;
  amountMinor: bigint;
  recipient: string;
  resolvedRecipient: string;
  paidTodayMinor: bigint;
  releasedFromReview?: boolean;
  limits: Limits;
};

export type Verdict = { action: "pay" } | { action: "review"; reason: string };

export function idempotencyKey(result: Pick<VerifiedResult, "campaignId" | "creator">): string {
  return `${result.campaignId}:${result.creator.ens.toLowerCase()}`;
}

export function checkPayment(c: PaymentCheck): Verdict {
  const expected = computeShare(c.result);
  if (c.amountMinor !== expected) {
    throw new VeyraError("INVALID_INPUT", "The amount is not the computed share.", {
      expected: expected.toString(),
      got: c.amountMinor.toString(),
    });
  }
  if (expected <= 0n) {
    throw new VeyraError("INVALID_INPUT", "Nothing is owed on this result.");
  }
  if (!c.resolvedRecipient) {
    throw new VeyraError("ENS_UNRESOLVED", `${c.result.creator.ens} has no payout account.`);
  }
  if (c.recipient.toLowerCase() !== c.resolvedRecipient.toLowerCase()) {
    throw new VeyraError("INVALID_INPUT", "The recipient is not the account on the creator's name.", {
      expected: c.resolvedRecipient,
      got: c.recipient,
    });
  }
  if (c.paidTodayMinor + expected > c.limits.perDayMinor) {
    throw new VeyraError("OVER_LIMIT", "This payout would pass the daily ceiling.", {
      paidToday: c.paidTodayMinor.toString(),
      perDay: c.limits.perDayMinor.toString(),
    });
  }
  if (expected > c.limits.perPayoutMinor && !c.releasedFromReview) {
    return { action: "review", reason: "Above the per payout ceiling. It waits for the review window." };
  }
  return { action: "pay" };
}

// expectedOut is the mid-price amount; quotedOut is what the venue will deliver.
export function checkQuote(args: { expectedOut: bigint; quotedOut: bigint; maxSlippageBps: number }): { slippageBps: number } {
  const { expectedOut, quotedOut, maxSlippageBps } = args;
  if (expectedOut <= 0n) throw new VeyraError("QUOTE_REJECTED", "No expected amount to compare against.");
  const shortfall = expectedOut > quotedOut ? expectedOut - quotedOut : 0n;
  const slippageBps = Number((shortfall * 10_000n) / expectedOut);
  if (slippageBps > maxSlippageBps) {
    throw new VeyraError("QUOTE_REJECTED", `Quote is ${(slippageBps / 100).toFixed(2)}% worse than the price. Limit is ${(maxSlippageBps / 100).toFixed(2)}%.`, {
      slippageBps,
      maxSlippageBps,
    });
  }
  return { slippageBps };
}

export function watDayStart(now: Date): Date {
  const watMs = now.getTime() + 60 * 60 * 1000;
  const dayStartWat = Math.floor(watMs / 86_400_000) * 86_400_000;
  return new Date(dayStartWat - 60 * 60 * 1000);
}
