import { isVeyraError } from "@veyra/core";
import type { DecideContext, Decision, Route } from "./engine";

const ROUTES: readonly Route[] = ["direct", "saucerswap", "uniswap"];

// Asks Lucel's reasoning endpoint, paid per call over x402 (PRD 4). Lucel holds the reasoning; Veyra
// holds no credential for it. Any failure throws, and withFallback turns that into a rules decision.
export type AskRoute = (q: {
  creator: string;
  amount: string;
  options: { route: Route; summary: string; slippage_percent?: string }[];
  notes: string[];
}) => Promise<{ route: string; reason: string; payment: { amountMinor: bigint; transaction: string } | null; url: string }>;

export function makeRemoteDecider(ask: AskRoute, opts: { timeoutMs?: number } = {}) {
  const timeoutMs = opts.timeoutMs ?? 20_000;
  return async function decide(ctx: DecideContext): Promise<Decision> {
    const question = {
      creator: ctx.creator,
      amount: ctx.amount,
      options: ctx.options.map((o) => ({
        route: o.route,
        summary: o.summary,
        ...(o.quote ? { slippage_percent: (o.quote.slippageBps / 100).toFixed(2) } : {}),
      })),
      notes: ctx.notes,
    };
    let timer: ReturnType<typeof setTimeout> | undefined;
    const slow = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new FallbackReason("timed out")), timeoutMs);
    });
    try {
      const a = await Promise.race([ask(question), slow]);
      const route = a.route as Route;
      if (!ROUTES.includes(route)) throw new FallbackReason("answered with an unknown route");
      const reason = a.reason.replace(/[—–]/g, ",").slice(0, 200) || "Chosen by Lucel's reasoning.";
      return {
        route,
        reason,
        by: "reasoning",
        ...(a.payment ? { paid: { amountMinor: a.payment.amountMinor, tx: a.payment.transaction, url: a.url } } : {}),
      };
    } finally {
      clearTimeout(timer);
    }
  };
}

export class FallbackReason extends Error {}

// Why the reasoning endpoint did not decide, in words the trail can carry.
export function fallbackReason(e: unknown): string {
  if (e instanceof FallbackReason) return e.message;
  if (isVeyraError(e) && e.code === "OVER_LIMIT") return "over the read ceiling";
  if (isVeyraError(e) && /enough USDC/.test(e.message)) return "unpaid, the agent's wallet is short";
  return "unreachable";
}

export async function ruleDecider(ctx: DecideContext): Promise<Decision> {
  const first = ctx.options[0];
  if (!first) throw new Error("no route options");
  const why: Record<Route, string> = {
    direct: "The treasury already holds the coin you asked for, so it pays you directly.",
    saucerswap: "You asked for a coin the treasury does not hold, so it swaps on Hedera first.",
    uniswap: "You asked to be paid on another chain, so it swaps through Uniswap there.",
  };
  return { route: first.route, reason: why[first.route], by: "rules" };
}

// The fallback is load bearing (PRD 4): whatever happens to the reasoning endpoint, the run completes
// on the rules and the trail says which one decided and why.
export function withFallback(primary: (c: DecideContext) => Promise<Decision>) {
  return async (ctx: DecideContext): Promise<Decision> => {
    try {
      return await primary(ctx);
    } catch (e) {
      const r = await ruleDecider(ctx);
      return { ...r, by: "rules", fallback: fallbackReason(e) };
    }
  };
}
