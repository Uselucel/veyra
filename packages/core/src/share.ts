import type { VerifiedResult } from "./schema";
import { VeyraError } from "./errors";

/**
 * compute_share, PRD 7.1. Integer maths in minor units (6 decimals).
 * gross = views * cpm / 1000, creator = gross * bps / 10000, both floored.
 * Flooring means the creator is never paid a fraction the brand did not fund.
 */
export function computeShare(result: Pick<VerifiedResult, "verifiedViews" | "rate" | "creatorShareBps">): bigint {
  const views = BigInt(result.verifiedViews);
  const cpm = BigInt(result.rate.amountMinor);
  const bps = BigInt(result.creatorShareBps);
  if (bps > 10_000n) throw new VeyraError("INVALID_INPUT", "Share above 100%.");
  const gross = (views * cpm) / 1000n;
  return (gross * bps) / 10_000n;
}

/** 65677500n -> "65.6775"; display rounding happens in the UI only. */
export function formatMinor(minor: bigint, decimals = 6): string {
  const neg = minor < 0n;
  const abs = neg ? -minor : minor;
  const base = 10n ** BigInt(decimals);
  const whole = abs / base;
  const frac = (abs % base).toString().padStart(decimals, "0").replace(/0+$/, "");
  return `${neg ? "-" : ""}${whole}${frac ? `.${frac}` : ""}`;
}

export const usd = (dollars: number): bigint => BigInt(Math.round(dollars * 1_000_000));
