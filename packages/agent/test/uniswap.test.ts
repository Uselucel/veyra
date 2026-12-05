import { describe, expect, it } from "vitest";
import { settle, type RouteOption } from "../src";
import { makeDeps } from "./fakes";

const ETH = "0x0000000000000000000000000000000000000000";
const CREATOR = "0x1111111111111111111111111111111111111111";
const uni = (slippageBps: number): RouteOption => ({
  route: "uniswap",
  summary: "Creator wants ETH on Unichain; swap on Uniswap v4.",
  quote: { slippageBps, tokenOut: ETH, amountOut: 16_000_000_000_000n, expectedOut: 16_010_000_000_000n },
});

describe("Uniswap v4 route", () => {
  it("swaps then transfers to the creator's EVM address, both ids on the receipt and in the trail", async () => {
    const { deps, store, hcs } = await makeDeps({ options: [uni(3)] });
    deps.resolveCreator = async () => ({ account: CREATOR, options: [uni(3)], notes: [] });
    let associationChecked = false;
    deps.isAssociated = async () => { associationChecked = true; return false; };
    deps.pay = async (a) => {
      expect(a).toMatchObject({ route: "uniswap", to: CREATOR, tokenOut: ETH });
      await a.recheck();
      return { swapTx: "0xswap", transferTx: "0xsend", tokenOut: "ETH", amountOut: 16_004_000_000_000n, outLabel: "0.000016 ETH on Unichain" };
    };
    const out = await settle("run1", deps);
    expect(out.status).toBe("paid");
    // Association is a Hedera rule; an EVM address is never asked.
    expect(associationChecked).toBe(false);
    expect([...store.rows.values()][0]).toMatchObject({ recipient: CREATOR, route: "uniswap", swapTx: "0xswap", transferTx: "0xsend", outTokenId: "ETH" });
    const paid = hcs.find((m) => m.kind === "paid")!;
    expect(paid).toMatchObject({ tx: "0xsend", swap: "0xswap", route: "uniswap", to: CREATOR });
    expect(String(paid.summary)).toContain("Uniswap v4");
    expect(String(paid.summary)).toContain("0.000016 ETH on Unichain");
  });

  it("a Uniswap quote worse than the ceiling refuses with SLIPPAGE_EXCEEDED and spends nothing", async () => {
    const { deps, store, transfers } = await makeDeps({ options: [uni(60)] });
    const out = await settle("run1", deps);
    expect(out).toMatchObject({ status: "refused", code: "SLIPPAGE_EXCEEDED" });
    expect(String((out as { message: string }).message)).toContain("Uniswap v4");
    expect(transfers).toHaveLength(0);
    expect(store.rows.size).toBe(0);
  });
});
