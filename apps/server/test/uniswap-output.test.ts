import { describe, expect, it } from "vitest";
import { zeroAddress, type Address, type Hex } from "viem";
import { swapOutput } from "../src/uniswap";
import fixture from "./fixtures/uniswap-swap-log.json";

// The PoolManager Swap log from the first live payout attempt: 0.70455 USDC in, ETH out.
const log = fixture.log as { data: Hex; topics: Hex[] };
const usdc = fixture.usdc as Address;

describe("swapOutput", () => {
  it("reads the ETH that arrived from the pool's own Swap event", () => {
    expect(swapOutput([log], { fee: 3000, tickSpacing: 60 }, usdc, zeroAddress)).toBe(177586306612212n);
  });
  it("ignores a Swap event from another pool", () => {
    expect(swapOutput([log], { fee: 500, tickSpacing: 10 }, usdc, zeroAddress)).toBeNull();
  });
});
