import { describe, expect, it } from "vitest";
import { VeyraError } from "@veyra/core";
import { settle, type RouteOption } from "../src";
import { makeDeps } from "./fakes";

const swap = (slippageBps: number): RouteOption => ({
  route: "saucerswap",
  summary: "Creator wants token 0.0.11720127; swap on SaucerSwap.",
  quote: { slippageBps, tokenOut: "0.0.11720127", amountOut: 65_400_000n, expectedOut: 65_500_000n },
});

describe("SaucerSwap route", () => {
  it("A8 swaps then transfers, with both transaction ids on the receipt and in the trail", async () => {
    const { deps, store, hcs } = await makeDeps({ options: [swap(20)] });
    const calls: string[] = [];
    let assocToken: string | undefined;
    deps.isAssociated = async (_a, t) => { assocToken = t; return true; };
    deps.pay = async (a) => {
      calls.push(`pay ${a.route} ${a.tokenOut}`);
      await a.recheck();
      return { transferTx: "0.0.2@2", swapTx: "0.0.2@1", tokenOut: a.tokenOut!, amountOut: 65_410_000n };
    };
    const out = await settle("run1", deps);
    expect(out.status).toBe("paid");
    expect(calls).toEqual(["pay saucerswap 0.0.11720127"]);
    expect(assocToken).toBe("0.0.11720127");
    const row = [...store.rows.values()][0]!;
    expect(row).toMatchObject({ transferTx: "0.0.2@2", swapTx: "0.0.2@1", outTokenId: "0.0.11720127", outAmountMinor: 65_410_000n });
    const paid = hcs.find((m) => m.kind === "paid")!;
    expect(paid).toMatchObject({ tx: "0.0.2@2", swap: "0.0.2@1", tokenOut: "0.0.11720127", route: "saucerswap" });
  });

  it("A9 a quote worse than the ceiling refuses with SLIPPAGE_EXCEEDED and spends nothing", async () => {
    const { deps, store, transfers, hcs } = await makeDeps({ options: [swap(51)] });
    const out = await settle("run1", deps);
    expect(out).toMatchObject({ status: "refused", code: "SLIPPAGE_EXCEEDED" });
    expect(transfers).toHaveLength(0);
    expect(store.rows.size).toBe(0);
    expect(hcs.some((m) => m.kind === "refused" && String(m.summary).includes("0.51%"))).toBe(true);
  });

  it("a quote that moves past the ceiling between deciding and swapping refuses and is not paid", async () => {
    const { deps, store } = await makeDeps({ options: [swap(10)] });
    deps.pay = async (a) => { await a.recheck(); throw new VeyraError("SLIPPAGE_EXCEEDED", "The quote moved. Nothing was spent."); };
    const out = await settle("run1", deps);
    expect(out).toMatchObject({ status: "refused", code: "SLIPPAGE_EXCEEDED" });
    expect([...store.rows.values()][0]?.status).toBe("failed");
  });

  it("no live quote refuses with QUOTE_REJECTED before anything is reserved", async () => {
    const { deps, store } = await makeDeps({ options: [{ route: "saucerswap", summary: "no quote" }] });
    const out = await settle("run1", deps);
    expect(out).toMatchObject({ status: "refused", code: "QUOTE_REJECTED" });
    expect(store.rows.size).toBe(0);
  });

  it("our endpoint failing is a failure in the trail, not a refusal", async () => {
    const { deps, store } = await makeDeps();
    deps.fetchResult = async () => { throw new VeyraError("UPSTREAM_FAILED", "The endpoint for the verified result answered 404. Nothing was paid."); };
    const out = await settle("run1", deps);
    expect(out).toMatchObject({ status: "refused", code: "UPSTREAM_FAILED" });
    expect(store.decisions.map((d) => d.kind)).toEqual(["failed"]);
  });
});
