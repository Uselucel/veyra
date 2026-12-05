import { describe, expect, it } from "vitest";
import { swapOutput } from "../src/uniswap";

// The PoolManager Swap log from the first live payout (Unichain Sepolia, tx 0xc6fabd2c...b5ee): 0.70455 USDC in.
const LOG = {"data": "0x0000000000000000000000000000000000000000000000000000a18388b8fbf4fffffffffffffffffffffffffffffffffffffffffffffffffffffffffff53fda000000000000000000000000000000000000000000041f2954de9182f464b9230000000000000000000000000000000000000000000000000016d2e472b164b0fffffffffffffffffffffffffffffffffffffffffffffffffffffffffffd0c2c0000000000000000000000000000000000000000000000000000000000000bb8", "topics": ["0x40e9cecb9f5f1f1c5b9c97dec2917b7ee92e57ba5563708daca94dd84ad7112f", "0x1927686e9757bb312fc499e480536d466c788dcdc86a1b62c82643157f05b603", "0x000000000000000000000000f70536b3bcc1bd1a972dc186a2cf84cc6da6be5d"]} as { data: `0x${string}`; topics: `0x${string}`[] };
const USDC = "0x31d0220469e10c4E71834a79b1f276d740d3768F";
const ETH = "0x0000000000000000000000000000000000000000";

describe("swapOutput", () => {
  it("reads the ETH that arrived from the pool's own Swap event", () => {
    expect(swapOutput([LOG], { fee: 3000, tickSpacing: 60 }, USDC, ETH)).toBe(177586306612212n);
  });
  it("ignores a Swap event from another pool", () => {
    expect(swapOutput([LOG], { fee: 500, tickSpacing: 10 }, USDC, ETH)).toBeNull();
  });
});
