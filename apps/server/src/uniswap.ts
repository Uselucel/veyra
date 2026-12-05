// Uniswap v4 on Unichain Sepolia (PRD 6.3): a live quote for paying a creator whose preferences name an EVM chain.
// Addresses come from env (UNISWAP_V4_QUOTER, UNISWAP_V4_STATEVIEW, UNICHAIN_USDC), never from source.
// The pay path (payUniswap) swaps through the Universal Router and then sends what arrived to the creator.
import { createPublicClient, createWalletClient, http, decodeEventLog, encodeAbiParameters, keccak256, parseAbi, getAddress, zeroAddress, maxUint160, maxUint256, type Address, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { unichainSepolia } from "viem/chains";
import { VeyraError } from "@veyra/core";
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
export const uniswapPayable = () => Boolean(uniswapReady() && env.UNISWAP_UNIVERSAL_ROUTER && env.PERMIT2 && env.EVM_TREASURY_PRIVATE_KEY);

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

/* ---------- Paying through Uniswap v4 ---------- */

const ERC20 = parseAbi([
  "function allowance(address owner, address spender) view returns (uint256)",
  "function approve(address spender, uint256 amount) returns (bool)",
  "function balanceOf(address owner) view returns (uint256)",
  "function transfer(address to, uint256 amount) returns (bool)",
  "function decimals() view returns (uint8)",
  "function symbol() view returns (string)",
  "event Transfer(address indexed from, address indexed to, uint256 value)",
]);
const PERMIT2_ABI = parseAbi([
  "function allowance(address owner, address token, address spender) view returns (uint160 amount, uint48 expiration, uint48 nonce)",
  "function approve(address token, address spender, uint160 amount, uint48 expiration)",
]);
const ROUTER = parseAbi(["function execute(bytes commands, bytes[] inputs, uint256 deadline) payable"]);
// Universal Router command and v4 action codes, read from the router's verified source on Unichain Sepolia.
const V4_SWAP = "0x10";
const ACTIONS = "0x060c0f"; // SWAP_EXACT_IN_SINGLE, SETTLE_ALL, TAKE_ALL
const EXACT_IN_SINGLE = [
  {
    type: "tuple",
    components: [
      { name: "poolKey", type: "tuple", components: [
        { name: "currency0", type: "address" }, { name: "currency1", type: "address" }, { name: "fee", type: "uint24" },
        { name: "tickSpacing", type: "int24" }, { name: "hooks", type: "address" },
      ] },
      { name: "zeroForOne", type: "bool" }, { name: "amountIn", type: "uint128" }, { name: "amountOutMinimum", type: "uint128" }, { name: "hookData", type: "bytes" },
    ],
  },
] as const;

const treasury = () => {
  if (!env.EVM_TREASURY_PRIVATE_KEY) throw new VeyraError("PAY_FAILED", "The EVM treasury on Unichain is not set up yet. Nothing was spent.");
  return privateKeyToAccount(env.EVM_TREASURY_PRIVATE_KEY as Hex);
};
export const evmTreasuryAddress = () => (env.EVM_TREASURY_PRIVATE_KEY ? treasury().address : null);

async function mined(hash: Hex, what: string) {
  const r = await client.waitForTransactionReceipt({ hash, timeout: 90_000 });
  if (r.status !== "success") throw new VeyraError("SWAP_FAILED", `${what} reverted on Unichain (${hash}).`, { tx: hash });
  return r;
}

// One-time approvals: the token to Permit2, then Permit2 to the router, each only when short or expiring.
async function ensureApprovals(wallet: ReturnType<typeof createWalletClient>, owner: Address, amount: bigint) {
  const usdc = getAddress(env.UNICHAIN_USDC!);
  const permit2 = getAddress(env.PERMIT2!);
  const router = getAddress(env.UNISWAP_UNIVERSAL_ROUTER!);
  const toPermit2 = await client.readContract({ address: usdc, abi: ERC20, functionName: "allowance", args: [owner, permit2] });
  if (toPermit2 < amount) await mined(await wallet.writeContract({ address: usdc, abi: ERC20, functionName: "approve", args: [permit2, maxUint256], account: wallet.account!, chain: unichainSepolia }), "Approving Permit2");
  const [allowed, expiration] = await client.readContract({ address: permit2, abi: PERMIT2_ABI, functionName: "allowance", args: [owner, usdc, router] });
  const soon = Math.floor(Date.now() / 1000) + 3600;
  if (allowed < amount || expiration < soon) {
    await mined(await wallet.writeContract({ address: permit2, abi: PERMIT2_ABI, functionName: "approve", args: [usdc, router, maxUint160, soon + 30 * 86400], account: wallet.account!, chain: unichainSepolia }), "Approving the router on Permit2");
  }
}

const fmt = (v: bigint, decimals: number, dp = 8) => {
  const d = 10n ** BigInt(decimals);
  const frac = (v % d).toString().padStart(decimals, "0").slice(0, dp).replace(/0+$/, "");
  return (v / d).toString() + (frac ? "." + frac : "");
};

// The V4_SWAP input: swap exact USDC in on the quoted pool, settle the USDC from the caller, take the output.
export function swapInput(qt: Pick<UniswapQuote, "fee" | "tickSpacing">, usdc: Address, out: Address, amountIn: bigint, minOut: bigint): Hex {
  const [c0, c1] = BigInt(usdc) < BigInt(out) ? [usdc, out] : [out, usdc];
  const zeroForOne = c0 === usdc;
  const swapParams = encodeAbiParameters(EXACT_IN_SINGLE, [
    { poolKey: { currency0: c0, currency1: c1, fee: qt.fee, tickSpacing: qt.tickSpacing, hooks: zeroAddress }, zeroForOne, amountIn, amountOutMinimum: minOut, hookData: "0x" },
  ]);
  const settle = encodeAbiParameters([{ type: "address" }, { type: "uint256" }], [usdc, amountIn]);
  const take = encodeAbiParameters([{ type: "address" }, { type: "uint256" }], [out, minOut]);
  return encodeAbiParameters([{ type: "bytes" }, { type: "bytes[]" }], [ACTIONS, [swapParams, settle, take]]);
}
export const ROUTER_ABI = ROUTER;
export const V4_SWAP_COMMAND = V4_SWAP;

const SWAP_EVENT = parseAbi(["event Swap(bytes32 indexed id, address indexed sender, int128 amount0, int128 amount1, uint160 sqrtPriceX96, uint128 liquidity, int24 tick, uint24 fee)"]);
// Deltas are from the swapper's side: the output currency's amount is positive, the USDC paid is negative.
export function swapOutput(logs: readonly { data: Hex; topics: readonly Hex[] }[], qt: Pick<UniswapQuote, "fee" | "tickSpacing">, usdc: Address, out: Address): bigint | null {
  const [c0, c1] = BigInt(usdc) < BigInt(out) ? [usdc, out] : [out, usdc];
  const id = keccak256(encodeAbiParameters(KEY, [c0, c1, qt.fee, qt.tickSpacing, zeroAddress]));
  for (const l of logs) {
    try {
      const d = decodeEventLog({ abi: SWAP_EVENT, data: l.data, topics: l.topics as [Hex, ...Hex[]] });
      if (d.eventName !== "Swap" || d.args.id !== id) continue;
      const got = c0 === usdc ? d.args.amount1 : d.args.amount0;
      return got > 0n ? got : null;
    } catch {
      /* not a Swap log */
    }
  }
  return null;
}

// Re-quotes after approvals, refuses above the slippage ceiling, re-checks the payout ceilings, swaps with a
// minimum out on chain, then sends exactly what arrived to the creator. Both transaction hashes come back.
export async function payUniswap(a: { to: string; tokenOut: string; amountMinor: bigint; maxSlippageBps: number; recheck: () => Promise<void> }) {
  if (!uniswapPayable()) throw new VeyraError("PAY_FAILED", "Uniswap v4 paying is not configured on this server. Nothing was spent.");
  const to = getAddress(a.to);
  const out = getAddress(a.tokenOut);
  const native = out === zeroAddress;
  const account = treasury();
  const wallet = createWalletClient({ account, chain: unichainSepolia, transport: http(env.UNICHAIN_RPC_URL, { timeout: 20_000 }) });
  const usdc = getAddress(env.UNICHAIN_USDC!);
  const held = await client.readContract({ address: usdc, abi: ERC20, functionName: "balanceOf", args: [account.address] });
  if (held < a.amountMinor) throw new VeyraError("PAY_FAILED", `The Unichain treasury holds ${fmt(held, 6, 6)} USDC, short of ${fmt(a.amountMinor, 6, 6)}. Nothing was spent.`);
  await ensureApprovals(wallet, account.address, a.amountMinor);

  // The deepest pool again, a fresh quote, and the ceiling, between deciding and swapping.
  const qt = await quoteUniswap(a.amountMinor, out);
  if (qt.slippageBps > a.maxSlippageBps) {
    throw new VeyraError("SLIPPAGE_EXCEEDED", `The Uniswap quote moved to ${(qt.slippageBps / 100).toFixed(2)}% under the pool price between deciding and swapping, above the ${(a.maxSlippageBps / 100).toFixed(2)}% ceiling. Nothing was spent.`, { slippageBps: qt.slippageBps });
  }
  await a.recheck();
  const minOut = (qt.expectedOut * BigInt(10_000 - a.maxSlippageBps)) / 10_000n;

  const input = swapInput(qt, usdc, out, a.amountMinor, minOut);
  const deadline = BigInt(Math.floor(Date.now() / 1000) + 300);

  const swapHash = await wallet.writeContract({ address: getAddress(env.UNISWAP_UNIVERSAL_ROUTER!), abi: ROUTER, functionName: "execute", args: [V4_SWAP, [input], deadline], account, chain: unichainSepolia });
  const swapReceipt = await mined(swapHash, "The swap");
  // What arrived: the PoolManager's own Swap event for this pool, read from the receipt. Exact, and it does not
  // depend on a balance read, which a load-balanced RPC can answer from a node a block behind.
  const amountOut = swapOutput(swapReceipt.logs, qt, usdc, out);
  if (amountOut == null) throw new VeyraError("SWAP_FAILED", `The swap left no Swap event for the pool (${swapHash}). The treasury keeps what it bought.`, { tx: swapHash });
  if (amountOut < minOut) throw new VeyraError("SWAP_FAILED", `The swap returned less than its minimum (${swapHash}).`, { tx: swapHash });

  const sendHash = native
    ? await wallet.sendTransaction({ to, value: amountOut, account, chain: unichainSepolia })
    : await wallet.writeContract({ address: out, abi: ERC20, functionName: "transfer", args: [to, amountOut], account, chain: unichainSepolia });
  await mined(sendHash, "Sending to the creator");
  const [decimals, symbol] = native ? [18, "ETH"] : await Promise.all([client.readContract({ address: out, abi: ERC20, functionName: "decimals" }), client.readContract({ address: out, abi: ERC20, functionName: "symbol" })]);
  return { swapTx: swapHash, transferTx: sendHash, tokenOut: native ? "ETH" : out, amountOut, outLabel: `${fmt(amountOut, Number(decimals))} ${symbol} on Unichain` };
}
