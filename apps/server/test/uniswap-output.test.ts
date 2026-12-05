import { describe, expect, it } from "vitest";
import { encodeAbiParameters, keccak256, pad, toEventSelector, zeroAddress, type Address, type Hex } from "viem";
import { swapOutput } from "../src/uniswap";
import fixture from "./fixtures/uniswap-swap-log.json";

// The PoolManager Swap log from the first live payout attempt: 0.70455 USDC in, ETH out. Its data is the
// receipt's; the indexed topics are rebuilt from the event signature, the pool key and the sender.
const usdc = fixture.usdc as Address;
const poolId = keccak256(encodeAbiParameters(
  [{ type: "address" }, { type: "address" }, { type: "uint24" }, { type: "int24" }, { type: "address" }],
  [zeroAddress, usdc, 3000, 60, zeroAddress],
));
const log = {
  data: fixture.data as Hex,
  topics: [
    toEventSelector("Swap(bytes32,address,int128,int128,uint160,uint128,int24,uint24)"),
    poolId,
    pad(fixture.sender as Address),
  ] as Hex[],
};

describe("swapOutput", () => {
  it("reads the ETH that arrived from the pool's own Swap event", () => {
    expect(swapOutput([log], { fee: 3000, tickSpacing: 60 }, usdc, zeroAddress)).toBe(177586306612212n);
  });
  it("ignores a Swap event from another pool", () => {
    expect(swapOutput([log], { fee: 500, tickSpacing: 10 }, usdc, zeroAddress)).toBeNull();
  });
});
