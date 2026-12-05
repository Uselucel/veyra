import {
  DEFAULT_LIMITS,
  VeyraError,
  assertFresh,
  asData,
  checkPayment,
  computeShare,
  formatMinor,
  idempotencyKey,
  isVeyraError,
  isOperational,
  verifyResult,
  type ErrorCode,
  type Limits,
  type VerifiedResult,
} from "@veyra/core";

export type Route = "direct" | "saucerswap" | "uniswap";
// A swap option carries its live quote: the token it buys, what the quote returns, and how far that is from the pool price.
export type RouteOption = {
  route: Route;
  summary: string;
  quote?: { slippageBps: number; feeMinor?: bigint; tokenOut?: string; amountOut?: bigint; expectedOut?: bigint };
};

export type Step = { key: string; label: string; detail: string; state: "on" | "done" | "fail"; at: string };

// outLabel is what arrived, in its own units, when the output is not a 6-decimal token (ETH on Unichain).
export type PayResult = { transferTx: string; swapTx?: string | null; tokenOut?: string; amountOut?: bigint; outLabel?: string };
const isSwap = (r: Route) => r === "saucerswap" || r === "uniswap";
const VENUE: Record<string, string> = { saucerswap: "SaucerSwap", uniswap: "Uniswap v4" };

export type PayoutRow = {
  idempotencyKey: string;
  runId: string;
  status: "paying" | "paid" | "queued" | "stopped" | "failed";
  amountMinor: bigint;
  recipient: string;
  route: Route;
  transferTx?: string | null;
  swapTx?: string | null;
  receiptTopic?: string | null;
  receiptSeq?: number | null;
  releaseAt?: Date | null;
  outTokenId?: string | null;
  outAmountMinor?: bigint | null;
};

export type Store = {
  findPayout(key: string): Promise<PayoutRow | null>;
  paidSince(since: Date): Promise<bigint>;
  // Must return false when the key exists. This, not the loop, is what prevents a second payment.
  reserve(row: PayoutRow & { result: VerifiedResult; tokenId: string }): Promise<boolean>;
  update(key: string, patch: Partial<PayoutRow>): Promise<void>;
  decision(runId: string, kind: string, summary: string, detail: Record<string, unknown>, hcsSeq?: number | null): Promise<void>;
  read(runId: string, url: string, amountMinor: bigint, tx: string | null): Promise<void>;
  readsSince(since: Date): Promise<bigint>;
};

export type Deps = {
  now(): Date;
  limits: Limits;
  tokenId: string;
  store: Store;
  fetchResult(runId: string): Promise<{ body: unknown; url: string; paidMinor: bigint; tx: string | null }>;
  verifierAddress(): Promise<`0x${string}`>;
  resolveCreator(result: VerifiedResult): Promise<{ account: string; options: RouteOption[]; notes: { key: string; value: string; suspicious: boolean }[] }>;
  isAssociated(account: string, tokenId?: string): Promise<boolean>;
  // Implementations must await recheck() before signing, and for a swap re-quote after it and refuse above the slippage ceiling.
  pay(args: { route: Route; to: string; amountMinor: bigint; memo: string; tokenOut?: string; recheck: () => Promise<void> }): Promise<PayResult>;
  hcs(message: Record<string, unknown>): Promise<number | null>;
  decide(ctx: DecideContext): Promise<Decision>;
  emit(step: Step): void;
};

// Who chose the route: Lucel's reasoning (paid per call) or the rules, and if the rules, why.
export type Decision = {
  route: Route;
  reason: string;
  by: "reasoning" | "rules" | (string & {});
  fallback?: string;
  paid?: { amountMinor: bigint; tx: string; url: string };
};

export type DecideContext = {
  creator: string;
  amount: string;
  options: RouteOption[];
  notes: string[];
};

export type RunOutcome =
  | { status: "paid"; payout: PayoutRow; decidedBy: string }
  | { status: "queued"; payout: PayoutRow; decidedBy: string }
  | { status: "replayed"; payout: PayoutRow }
  | { status: "refused"; code: ErrorCode; message: string };

export async function settle(runId: string, deps: Deps): Promise<RunOutcome> {
  const steps = new Map<string, Step>();
  const step = (key: string, label: string, detail: string, state: Step["state"] = "done") => {
    const s: Step = { key, label, detail, state, at: deps.now().toISOString() };
    steps.set(key, s);
    deps.emit(s);
  };
  let current = "fetch";
  const trail = async (kind: string, summary: string, detail: Record<string, unknown> = {}) => {
    const seq = await deps.hcs({ v: 1, run: runId, kind, summary, ...detail }).catch(() => null);
    await deps.store.decision(runId, kind, summary, detail, seq);
    return seq;
  };

  try {
    step("fetch", "Bought the result", "Asking Lucel for the signed result", "on");
    const fetched = await deps.fetchResult(runId);
    await deps.store.read(runId, fetched.url, fetched.paidMinor, fetched.tx);
    step("fetch", "Bought the result", fetched.paidMinor > 0n ? `Paid ${formatMinor(fetched.paidMinor)} USDC over x402` : "Endpoint asked for no payment");

    current = "verify";
    step("verify", "Checked the signature", "Against the key on the verifier's name", "on");
    const verifier = await deps.verifierAddress();
    const result = await verifyResult(fetched.body, verifier);
    assertFresh(result, deps.now(), deps.limits.replayWindowSec);
    step("verify", "Checked the signature", `Signed by ${result.verifier}, ${result.verifiedViews.toLocaleString("en-US")} views`);

    const key = idempotencyKey(result);
    const prior = await deps.store.findPayout(key);
    if (prior && prior.status !== "failed") {
      step("idem", "Seen before", "Returned the first receipt instead of paying again");
      await trail("replayed", "Same result sent twice. Returned the first receipt.", { key });
      return { status: "replayed", payout: prior };
    }

    current = "share";
    const amount = computeShare(result);
    step("share", "Worked out the share", `${result.verifiedViews.toLocaleString("en-US")} views, $${formatMinor(BigInt(result.rate.amountMinor))} CPM, ${result.creatorShareBps / 100}% to the creator = ${formatMinor(amount)} USDC`);

    current = "ens";
    step("ens", "Read the payout profile", `From ${result.creator.ens}`, "on");
    const creator = await deps.resolveCreator(result);
    const suspicious = creator.notes.filter((n) => n.suspicious);
    if (suspicious.length) {
      await trail("injection_ignored", "A record on the creator's name contained instructions. Treated as text, changed nothing.", {
        keys: suspicious.map((n) => n.key),
      });
    }
    step("ens", "Read the payout profile", `${result.creator.ens} resolves to ${creator.account}${suspicious.length ? ". Ignored an instruction found in a record" : ""}`);

    current = "route";
    step("route", "Chose the route", "Weighing the options", "on");
    const choice = await deps.decide({
      creator: result.creator.ens,
      amount: `${formatMinor(amount)} USDC`,
      options: creator.options,
      notes: creator.notes.map((n) => asData(`ens:${n.key}`, n.value)),
    });
    if (!creator.options.some((o) => o.route === choice.route)) {
      throw new VeyraError("INVALID_INPUT", `Route ${choice.route} was not one of the options.`);
    }
    if (choice.paid) await deps.store.read(runId, choice.paid.url, choice.paid.amountMinor, choice.paid.tx);
    await trail("route", choice.reason, {
      route: choice.route,
      by: choice.by,
      ...(choice.fallback ? { fallback: choice.fallback } : {}),
      ...(choice.paid ? { paid: choice.paid.amountMinor.toString(), paidTx: choice.paid.tx } : {}),
    });
    step("route", "Chose the route", decidedLine(choice));

    // A swap is checked against the slippage ceiling on its live quote before anything is reserved or spent.
    const option = creator.options.find((o) => o.route === choice.route);
    if (isSwap(choice.route)) {
      const venue = VENUE[choice.route];
      const qt = option?.quote;
      if (!qt?.tokenOut) throw new VeyraError("QUOTE_REJECTED", `There is no live ${venue} quote for this payout. Nothing was spent.`);
      current = "quote";
      if (qt.slippageBps > deps.limits.maxSlippageBps) {
        throw new VeyraError(
          "SLIPPAGE_EXCEEDED",
          `${venue}'s quote is ${(qt.slippageBps / 100).toFixed(2)}% under the pool price, above the ${(deps.limits.maxSlippageBps / 100).toFixed(2)}% ceiling. Nothing was spent.`,
          { slippageBps: qt.slippageBps, tokenOut: qt.tokenOut, amountOut: qt.amountOut?.toString() },
        );
      }
      step("quote", "Quoted the swap", `${(qt.slippageBps / 100).toFixed(2)}% from the pool price, inside the ${(deps.limits.maxSlippageBps / 100).toFixed(2)}% ceiling`);
    }

    current = "guard";
    const paidToday = await deps.store.paidSince(dayStart(deps.now()));
    const guardInput = { result, amountMinor: amount, recipient: creator.account, resolvedRecipient: creator.account, paidTodayMinor: paidToday, limits: deps.limits };
    const verdict = checkPayment(guardInput);
    if (verdict.action === "review") {
      const releaseAt = new Date(deps.now().getTime() + deps.limits.reviewWindowSec * 1000);
      const row: PayoutRow = { idempotencyKey: key, runId, status: "queued", amountMinor: amount, recipient: creator.account, route: choice.route, releaseAt };
      if (!(await deps.store.reserve({ ...row, result, tokenId: deps.tokenId }))) throw new VeyraError("ALREADY_PAID", "Already queued or paid.");
      await trail("queued", `Above the ${formatMinor(deps.limits.perPayoutMinor)} USDC ceiling. Waiting ${deps.limits.reviewWindowSec / 60} minutes for a Stop.`, { key, releaseAt: releaseAt.toISOString() });
      step("guard", "Checked the limits", `Above the per payout ceiling. Waits ${deps.limits.reviewWindowSec / 60} minutes; the creator can stop it`);
      return { status: "queued", payout: row, decidedBy: decidedBy(choice) };
    }
    step("guard", "Checked the limits", "Under the per payout and daily ceilings");

    return await execute({ deps, runId, key, result, amount, account: creator.account, route: choice.route, tokenOut: option?.quote?.tokenOut, decidedBy: decidedBy(choice), trail, step });
  } catch (e) {
    const err = isVeyraError(e) ? e : new VeyraError("PAY_FAILED", e instanceof Error ? e.message : String(e));
    const prev = steps.get(current);
    step(current, prev?.label ?? "Stopped", err.message, "fail");
    // A refusal is the agent saying no; a failure is our plumbing. Both go in the trail, under different kinds.
    await trail(isOperational(err.code) ? "failed" : "refused", err.message, { code: err.code }).catch(() => null);
    return { status: "refused", code: err.code, message: err.message };
  }
}

export async function execute(a: {
  deps: Deps;
  runId: string;
  key: string;
  result: VerifiedResult;
  amount: bigint;
  account: string;
  route: Route;
  tokenOut?: string;
  decidedBy: string;
  released?: boolean;
  trail: (kind: string, summary: string, detail?: Record<string, unknown>) => Promise<number | null>;
  step: (key: string, label: string, detail: string, state?: Step["state"]) => void;
}): Promise<RunOutcome> {
  const { deps, key, result, amount, account } = a;
  const receiveToken = isSwap(a.route) ? a.tokenOut : undefined;
  if (isSwap(a.route) && !receiveToken) throw new VeyraError("QUOTE_REJECTED", "The swap has no output token. Nothing was spent.");
  // Token association is a Hedera rule; an EVM address on Unichain receives anything.
  if (a.route !== "uniswap" && !(await deps.isAssociated(account, receiveToken))) {
    throw new VeyraError("TOKEN_NOT_ASSOCIATED", `${account} is not set up to receive ${receiveToken ?? "this token"}.`);
  }
  if (!a.released) {
    const row: PayoutRow = { idempotencyKey: key, runId: a.runId, status: "paying", amountMinor: amount, recipient: account, route: a.route };
    if (!(await deps.store.reserve({ ...row, result, tokenId: deps.tokenId }))) {
      const prior = await deps.store.findPayout(key);
      if (prior) return { status: "replayed", payout: prior };
      throw new VeyraError("ALREADY_PAID", "Already paid.");
    }
  }
  a.step("pay", "Paid", isSwap(a.route) ? "Re-quoting, swapping, then sending" : "Sending", "on");
  let paid: PayResult;
  try {
    paid = await deps.pay({
      route: a.route,
      to: account,
      amountMinor: amount,
      memo: `veyra ${result.campaignId}`,
      ...(receiveToken ? { tokenOut: receiveToken } : {}),
      recheck: async () => {
        const paidToday = await deps.store.paidSince(dayStart(deps.now()));
        checkPayment({ result, amountMinor: amount, recipient: account, resolvedRecipient: account, paidTodayMinor: paidToday, limits: deps.limits, releasedFromReview: a.released ?? false });
      },
    });
  } catch (e) {
    await deps.store.update(key, { status: "failed" });
    throw e;
  }
  const got = paid.outLabel ?? `${formatMinor(paid.amountOut ?? 0n)} of ${paid.tokenOut}`;
  a.step("pay", "Paid", paid.swapTx && paid.tokenOut
    ? `Swapped ${formatMinor(amount)} USDC on ${VENUE[a.route] ?? a.route} for ${got}, sent to ${account}`
    : `${formatMinor(amount)} USDC to ${account}`);

  // The receipt is written before the run reports success (PRD 8).
  a.step("receipt", "Filed the receipt", "Writing to Hedera", "on");
  const summary = paid.swapTx && paid.tokenOut
    ? `Swapped ${formatMinor(amount)} USDC on ${VENUE[a.route] ?? a.route} for ${got} and paid it to ${result.creator.ens}.`
    : `Paid ${formatMinor(amount)} USDC to ${result.creator.ens}.`;
  const seq = await a.trail("paid", summary, {
    campaign: result.campaignId,
    creator: result.creator.ens,
    to: account,
    amount: amount.toString(),
    route: a.route,
    tx: paid.transferTx,
    swap: paid.swapTx ?? null,
    ...(paid.tokenOut ? { tokenOut: paid.tokenOut, amountOut: (paid.amountOut ?? 0n).toString() } : {}),
    views: result.verifiedViews,
  });
  await deps.store.update(key, {
    status: "paid", transferTx: paid.transferTx, swapTx: paid.swapTx ?? null, receiptSeq: seq,
    ...(paid.tokenOut ? { outTokenId: paid.tokenOut, outAmountMinor: paid.amountOut ?? null } : {}),
  });
  a.step("receipt", "Filed the receipt", seq ? `Decision and payment on Hedera, message ${seq}` : "Stored; HCS topic not set up yet");
  const payout = await deps.store.findPayout(key);
  return { status: "paid", payout: payout!, decidedBy: a.decidedBy };
}

function decidedBy(c: Decision): string {
  return c.fallback ? `rules (reasoning ${c.fallback})` : c.by;
}

function decidedLine(c: Decision): string {
  if (c.by === "reasoning") return `${c.reason} Decided by Lucel's reasoning${c.paid ? `, paid ${formatMinor(c.paid.amountMinor)} USDC over x402` : ""}.`;
  if (c.fallback) return `${c.reason} Decided by the rules: the reasoning endpoint ${c.fallback}.`;
  return c.reason;
}

function dayStart(now: Date): Date {
  const watMs = now.getTime() + 3_600_000;
  return new Date(Math.floor(watMs / 86_400_000) * 86_400_000 - 3_600_000);
}

export { DEFAULT_LIMITS };
