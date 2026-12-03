import type { VerifiedResult } from "./schema";
import { VeyraError } from "./errors";

// Both divisions floor, so the payout never exceeds what the brand funded.
export function computeShare(result: Pick<VerifiedResult, "verifiedViews" | "rate" | "creatorShareBps">): bigint {
  const views = BigInt(result.verifiedViews);
  const cpm = BigInt(result.rate.amountMinor);
  const bps = BigInt(result.creatorShareBps);
  if (bps > 10_000n) throw new VeyraError("INVALID_INPUT", "Share above 100%.");
  const gross = (views * cpm) / 1000n;
  return (gross * bps) / 10_000n;
}

export function formatMinor(minor: bigint, decimals = 6): string {
  const neg = minor < 0n;
  const abs = neg ? -minor : minor;
  const base = 10n ** BigInt(decimals);
  const whole = abs / base;
  const frac = (abs % base).toString().padStart(decimals, "0").replace(/0+$/, "");
  return `${neg ? "-" : ""}${whole}${frac ? `.${frac}` : ""}`;
}

export const usd = (dollars: number): bigint => BigInt(Math.round(dollars * 1_000_000));
