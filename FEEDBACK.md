# Uniswap developer feedback

From building Veyra at ETHGlobal Agentic Markets, 3 to 6 Dec 2026. Veyra is a settlement agent: when a creator's ENS payment preference names an EVM chain, it quotes a Uniswap v4 swap on Unichain Sepolia (chain 1301) before choosing how to pay. The quote and the swap are both in `apps/server/src/uniswap.ts`. The swap landed late, on the third day; the section near the end says what got in the way.

## What worked

- `V4Quoter.quoteExactInputSingle` through a plain `eth_call` returns `(amountOut, gasEstimate)` directly. On the USDC/ETH 0.3% pool, 1 USDC quoted 0.000252056 ETH, within 1 basis point of the pool's spot price after its fee. Once the call was shaped right it was reliable.
- `StateView` makes reading `slot0` and liquidity for a pool id easy, without touching the PoolManager's storage layout.

## Friction, in the order we hit it

1. **The deployments page moves.** `docs.uniswap.org/contracts/v4/deployments` answers a 301 to `developers.uniswap.org`, then a 303 to an `llms.mdx` page. Fine in a browser, surprising in a script or an agent's fetch tool.
2. **Names differ between docs and code.** The docs table says "Quoter"; the contract and the periphery repo call it `V4Quoter`. We searched for the wrong name first.
3. **Two Universal Routers for chain 1301**, with no line saying which one to use for v4. We had to read bytecode sizes and release notes to guess.
4. **Native ETH sorts first.** With `address(0)` as `currency0`, a USDC to ETH swap is `zeroForOne = false`. Obvious once seen, easy to get backwards, and the quoter happily returns a number either way for a pool that exists.
5. **The quoter takes one nested tuple** `((PoolKey), bool, uint128, bytes)`. A flat ABI, which is what most quick examples show, fails to encode. A copy-paste ABI fragment for each quoter function on the docs page would have saved us a while.
6. **Testnet fee tiers sit far apart in price.** The same USDC/ETH pair quoted about 3x more ETH on the 0.05% tier than on the 0.3% tier, because the 0.05% pool is off market. An agent that picks the cheapest fee or the best quote gets a price that would never fill on mainnet. We now pick the deepest pool by `getLiquidity` and say so in a comment.
7. **Empty pools fail opaquely.** Pools that are initialised with zero liquidity revert through the quoter as `UnexpectedRevertBytes(0x7c9c6e8f…)` (that is `PriceLimitAlreadyExceeded`) and `UnexpectedRevertBytes(0x7a5ed734…)` (`NotEnoughLiquidity(poolId)`). We decoded both by hashing selectors by hand. Surfacing the inner error name, or listing the wrapped selectors in the docs, would help.
8. **`getSlot0` returns zeros for a pool that does not exist** instead of reverting. That is defensible, but it means "no pool" and "pool at price zero" look the same unless you also check liquidity.

## The swap landed late

It went live on 5 Dec, the day before the deadline: 0.69825 USDC to 0.00017599 ETH through the Universal Router, then sent to the creator. What held it up:

- **Funding the treasury.** Circle's USDC faucet was quick. Every Unichain Sepolia ETH faucet we tried wanted a mainnet balance, a GitHub link or a connected wallet, so we bridged Sepolia ETH through the L1 standard bridge instead.
- **Which router.** The 2.1.2 router adds `minHopPriceX36` to `ExactInputSingleParams`; the older one does not. We read the verified source to tell them apart (item 3).
- **Measuring what arrived.** Our first live swap succeeded, but reading the balance at the swap's block hit an RPC node a block behind. We now read the output from the PoolManager's `Swap` event in the receipt, which is exact and needs no extra call.
- **Testing before funding.** With no fork tool to hand, we simulated `execute` with `eth_call` state overrides (USDC balance, token allowance and the Permit2 allowance slot). It caught nothing, but it meant the first real swap was not the first try.

## What would have helped most

A single page per chain with every v4 address, the recommended router, and a working quote call (ABI fragment and arguments) for one real testnet pool.
