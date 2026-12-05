// Uniswap v4 on Unichain Sepolia (PRD 6.3): a live quote for paying a creator whose preferences name an EVM chain.
// Addresses come from env (UNISWAP_V4_QUOTER, UNISWAP_V4_STATEVIEW, UNICHAIN_USDC), never from source.
// The swap itself is not live yet: it needs a funded EVM treasury on Unichain. See FEEDBACK.md.
import { createPublicClient, http, encodeAbiParameters, keccak256, parseAbi, getAddress, zeroAddress, type Address } from "viem";
import { unichainSepolia } from "viem/chains";
import { env } from "./env";

const client = createPublicClient({ chain: unichainSepolia, transport: http(env.UNICHAIN_RPC_URL, { timeout: 10_000 }) });

const STATE_VIEW = parseAbi([
  "function getSlot0(bytes32 poolId) view returns (uint160 sqrtPriceX96, int24 tick, uint24 protocolFee, uint24 lpFee)",
  "function getLiquidity(bytes32 poolId) view returns (uint128)",
]);
// The quoter takes one nested tuple; a flat ABI fails to encode (FEEDBACK.md, item 5).
const QUOTER = [
  {
    type: "function", name: "quoteExactInputSingle", stateMutability: "nonpayable",
    inputs: [{ name: "params", type: "tuple", components: [
      { name: "poolKey", type: "tuple", components: [
        { name: "currency0", type: "address" }, { name: "currency1", type: "address" }, { name: "fee", type: "uint24" },
        { name: "tickSpacing", type: "int24" }, { name: "hooks", type: "address" },
      ] },
      { name: "zeroForOne", type: "bool" }, { name: "exactAmount", type: "uint128" }, { name: "hookData", type: "bytes" },
    ] }],
    outputs: [{ name: "amountOut", type: "uint256" }, { name: "gasEstimate", type: "uint256" }],
  },
] as const;

const TIERS = [[100, 1], [500, 10], [3000, 60], [10000, 200]] as const;
const KEY = [{ type: "address" }, { type: "address" }, { type: "uint24" }, { type: "int24" }, { type: "address" }] as const;
const Q192 = 1n << 192n;

export type UniswapQuote = { fee: number; tickSpacing: number; liquidity: bigint; amountIn: bigint; amountOut: bigint; expectedOut: bigint; slippageBps: number; tokenOut: Address };

export const uniswapReady = () => Boolean(env.UNISWAP_V4_QUOTER && env.UNISWAP_V4_STATEVIEW && env.UNICHAIN_USDC);

// Quotes USDC into tokenOut (address(0) for native ETH) on the deepest initialised pool without hooks.
// Deepest, not cheapest: testnet tiers can sit far off market (FEEDBACK.md, item 6).
export async function quoteUniswap(amountIn: bigint, tokenOut: Address = zeroAddress): Promise<UniswapQuote> {
  if (!uniswapReady()) throw new Error("Uniswap is not configured");
  const usdc = getAddress(env.UNICHAIN_USDC!);
  const out = getAddress(tokenOut);
  const [c0, c1] = BigInt(usdc) < BigInt(out) ? [usdc, out] : [out, usdc];
  const zeroForOne = c0 === usdc;
  const pools = await Promise.all(
    TIERS.map(async ([fee, tickSpacing]) => {
      const id = keccak256(encodeAbiParameters(KEY, [c0, c1, fee, tickSpacing, zeroAddress]));
      const [slot, liquidity] = await Promise.all([
        client.readContract({ address: env.UNISWAP_V4_STATEVIEW as Address, abi: STATE_VIEW, functionName: "getSlot0", args: [id] }),
        client.readContract({ address: env.UNISWAP_V4_STATEVIEW as Address, abi: STATE_VIEW, functionName: "getLiquidity", args: [id] }),
      ]);
      // getSlot0 answers zeros for a pool that does not exist rather than reverting (FEEDBACK.md, item 8).
      return { fee, tickSpacing, sqrtP: slot[0], liquidity };
    }),
  );
  const best = pools.filter((p) => p.sqrtP > 0n && p.liquidity > 0n).sort((a, b) => (b.liquidity > a.liquidity ? 1 : -1))[0];
  if (!best) throw new Error("no Uniswap v4 pool with liquidity for this pair");
  const { result } = await client.simulateContract({
    address: env.UNISWAP_V4_QUOTER as Address,
    abi: QUOTER,
    functionName: "quoteExactInputSingle",
    args: [{ poolKey: { currency0: c0, currency1: c1, fee: best.fee, tickSpacing: best.tickSpacing, hooks: zeroAddress }, zeroForOne, exactAmount: amountIn, hookData: "0x" }],
  });
  const afterFee = (amountIn * BigInt(1_000_000 - best.fee)) / 1_000_000n;
  const p2 = best.sqrtP * best.sqrtP;
  const expectedOut = zeroForOne ? (afterFee * p2) / Q192 : (afterFee * Q192) / p2;
  const amountOut = result[0];
  const slippageBps = expectedOut > 0n ? Math.max(0, Number(((expectedOut - amountOut) * 10_000n + expectedOut - 1n) / expectedOut)) : 10_000;
  return { fee: best.fee, tickSpacing: best.tickSpacing, liquidity: best.liquidity, amountIn, amountOut, expectedOut, slippageBps, tokenOut: out };
}
