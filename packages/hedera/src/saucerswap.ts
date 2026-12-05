// SaucerSwap V2 on Hedera (PRD 6.2): quote by simulating the router against live state, measure slippage
// against the pool's mid price after its fee, swap with a minimum out, then the caller transfers.
import { AccountAllowanceApproveTransaction, ContractExecuteTransaction, ContractId, type Client, Status } from "@hiero-ledger/sdk";
import { decodeFunctionResult, encodeFunctionData, parseAbi, type Hex } from "viem";
import { VeyraError } from "@veyra/core";
import { MIRROR, entityToEvm, parseKey, type HederaNetwork } from "./index";

export type SaucerConfig = { network: HederaNetwork; router: string; factory: string };

const ROUTER = parseAbi([
  "struct ExactInputSingleParams { address tokenIn; address tokenOut; uint24 fee; address recipient; uint256 deadline; uint256 amountIn; uint256 amountOutMinimum; uint160 sqrtPriceLimitX96; }",
  "function exactInputSingle(ExactInputSingleParams params) payable returns (uint256 amountOut)",
]);
const FACTORY = parseAbi(["function getPool(address tokenA, address tokenB, uint24 fee) view returns (address)"]);
const POOL = parseAbi([
  "function slot0() view returns (uint160 sqrtPriceX96, int24 tick, uint16 observationIndex, uint16 observationCardinality, uint16 observationCardinalityNext, uint32 feeProtocol, bool unlocked)",
  "function token0() view returns (address)",
]);
export const FEE_TIERS = [500, 1500, 3000, 10000] as const;
const ZERO = "0x0000000000000000000000000000000000000000";
const Q192 = 1n << 192n;

async function mirrorCall(network: HederaNetwork, to: string, data: Hex, from?: string): Promise<Hex> {
  const res = await fetch(`${MIRROR[network]}/api/v1/contracts/call`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ to, data, estimate: false, gas: 1_000_000, ...(from ? { from } : {}) }),
    signal: AbortSignal.timeout(15_000),
  });
  const j = (await res.json().catch(() => ({}))) as { result?: Hex; _status?: { messages?: { message?: string; detail?: string }[] } };
  if (!res.ok || !j.result) {
    const m = j._status?.messages?.[0];
    throw new Error(m?.detail || m?.message || `mirror call answered ${res.status}`);
  }
  return j.result;
}

export type SwapQuote = {
  tokenIn: string;
  tokenOut: string;
  fee: number;
  pool: string;
  amountIn: bigint;
  amountOut: bigint;
  // What amountIn would buy at the pool's mid price, after the pool's fee.
  expectedOut: bigint;
  // How much worse the quote is than expectedOut, in basis points, rounded up.
  slippageBps: number;
};

export const tokenEvm = (id: string) => entityToEvm(id).toLowerCase() as `0x${string}`;

// The best quote across fee tiers. The router is simulated from the payer's own address, so the quote
// accounts for its allowance and associations exactly as the swap will.
export async function quoteSwap(cfg: SaucerConfig, a: { tokenIn: string; tokenOut: string; amountIn: bigint; payerEvm: string }): Promise<SwapQuote> {
  const tin = tokenEvm(a.tokenIn);
  const tout = tokenEvm(a.tokenOut);
  const quotes: SwapQuote[] = [];
  const errors: string[] = [];
  for (const fee of FEE_TIERS) {
    try {
      const poolHex = await mirrorCall(cfg.network, tokenEvm(cfg.factory), encodeFunctionData({ abi: FACTORY, functionName: "getPool", args: [tin, tout, fee] }));
      const pool = decodeFunctionResult({ abi: FACTORY, functionName: "getPool", data: poolHex });
      if (pool.toLowerCase() === ZERO) continue;
      const [slot, t0] = await Promise.all([
        mirrorCall(cfg.network, pool, encodeFunctionData({ abi: POOL, functionName: "slot0" })),
        mirrorCall(cfg.network, pool, encodeFunctionData({ abi: POOL, functionName: "token0" })),
      ]);
      const [sqrtP] = decodeFunctionResult({ abi: POOL, functionName: "slot0", data: slot });
      const token0 = decodeFunctionResult({ abi: POOL, functionName: "token0", data: t0 }).toLowerCase();
      const afterFee = (a.amountIn * BigInt(1_000_000 - fee)) / 1_000_000n;
      const p2 = sqrtP * sqrtP;
      const expectedOut = token0 === tin ? (afterFee * p2) / Q192 : (afterFee * Q192) / p2;
      const data = encodeFunctionData({
        abi: ROUTER,
        functionName: "exactInputSingle",
        args: [{ tokenIn: tin, tokenOut: tout, fee, recipient: a.payerEvm as `0x${string}`, deadline: BigInt(Math.floor(Date.now() / 1000) + 600), amountIn: a.amountIn, amountOutMinimum: 0n, sqrtPriceLimitX96: 0n }],
      });
      const out = decodeFunctionResult({ abi: ROUTER, functionName: "exactInputSingle", data: await mirrorCall(cfg.network, tokenEvm(cfg.router), data, a.payerEvm) });
      const slippageBps = expectedOut > 0n ? Number(((expectedOut - out) * 10_000n + expectedOut - 1n) / expectedOut) : 10_000;
      quotes.push({ tokenIn: a.tokenIn, tokenOut: a.tokenOut, fee, pool, amountIn: a.amountIn, amountOut: out, expectedOut, slippageBps: Math.max(0, slippageBps) });
    } catch (e) {
      errors.push(`${fee}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  const best = quotes.sort((x, y) => (y.amountOut > x.amountOut ? 1 : y.amountOut < x.amountOut ? -1 : 0))[0];
  if (!best) throw new VeyraError("QUOTE_REJECTED", `SaucerSwap has no quote for ${a.tokenIn} to ${a.tokenOut}. Nothing was spent.`, { errors });
  return best;
}

// Lets the router pull exactly what the swap needs from the payer.
export async function approveRouter(client: Client, cfg: SaucerConfig, a: { owner: string; ownerKey: string; tokenId: string; amount: bigint }) {
  const tx = await new AccountAllowanceApproveTransaction()
    .approveTokenAllowance(a.tokenId, a.owner, ContractId.fromString(cfg.router).toString(), Number(a.amount))
    .freezeWith(client)
    .sign(parseKey(a.ownerKey));
  const r = await (await tx.execute(client)).getReceipt(client);
  if (r.status !== Status.Success) throw new VeyraError("SWAP_FAILED", `Approving the router failed: ${r.status.toString()}.`);
}

// Swaps exactly amountIn and refuses on chain if fewer than minOut arrive. The output lands with the payer.
export async function swapExactIn(client: Client, cfg: SaucerConfig, a: { quote: SwapQuote; minOut: bigint; payerEvm: string; payerKey: string }) {
  const data = encodeFunctionData({
    abi: ROUTER,
    functionName: "exactInputSingle",
    args: [{ tokenIn: tokenEvm(a.quote.tokenIn), tokenOut: tokenEvm(a.quote.tokenOut), fee: a.quote.fee, recipient: a.payerEvm as `0x${string}`, deadline: BigInt(Math.floor(Date.now() / 1000) + 300), amountIn: a.quote.amountIn, amountOutMinimum: a.minOut, sqrtPriceLimitX96: 0n }],
  });
  const tx = await new ContractExecuteTransaction()
    .setContractId(ContractId.fromString(cfg.router))
    .setGas(1_000_000)
    .setFunctionParameters(Buffer.from(data.slice(2), "hex"))
    .freezeWith(client)
    .sign(parseKey(a.payerKey));
  const resp = await tx.execute(client);
  const id = resp.transactionId.toString();
  let record;
  try {
    record = await resp.getRecord(client);
  } catch (e) {
    throw new VeyraError("SWAP_FAILED", `The swap reverted (${e instanceof Error ? e.message : String(e)}). The USDC did not leave.`, { tx: id });
  }
  const result = record.contractFunctionResult;
  const amountOut = result ? decodeFunctionResult({ abi: ROUTER, functionName: "exactInputSingle", data: `0x${Buffer.from(result.bytes).toString("hex")}` }) : a.minOut;
  return { swapTx: id, amountOut };
}
